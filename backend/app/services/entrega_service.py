# Serviço de entregas e rastreamento de entregadores
# Tabelas: tb_entregadores_<cnpj>, tb_entregas_<cnpj>, tb_localizacao_<cnpj>

import re
from datetime import datetime
from typing import Any, Optional

import math

import requests

from app.db.database import connection, execute_query

# Reutiliza a geocodificação do módulo de vendas (Nominatim + cache)
from app.services.vendas_service import _montar_query, geocodificar


def _cnpj_limpo(cnpj: str) -> str:
    return re.sub(r"[^0-9A-Za-z_-]", "", cnpj)


def _garantir_tabelas(cnpj: str) -> None:
    c = _cnpj_limpo(cnpj)
    with connection() as conn:
        cursor = conn.cursor()
        try:
            # Entregadores
            cursor.execute(
                f"""
                CREATE TABLE IF NOT EXISTS `tb_entregadores_{c}` (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    nome VARCHAR(255) NOT NULL,
                    telefone VARCHAR(50) DEFAULT '',
                    email VARCHAR(255) DEFAULT '',
                    senha VARCHAR(255) DEFAULT '',
                    ativo TINYINT(1) NOT NULL DEFAULT 1,
                    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                )
                """
            )

            # Entregas
            cursor.execute(
                f"""
                CREATE TABLE IF NOT EXISTS `tb_entregas_{c}` (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    entregador_id INT NULL,
                    pedido_id INT NULL,
                    pedido_descricao VARCHAR(500) DEFAULT '',
                    cliente_nome VARCHAR(255) DEFAULT '',
                    cliente_endereco VARCHAR(500) DEFAULT '',
                    cliente_cidade VARCHAR(255) DEFAULT '',
                    cliente_uf VARCHAR(2) DEFAULT '',
                    cliente_cep VARCHAR(20) DEFAULT '',
                    valor_total DECIMAL(10,2) DEFAULT 0,
                    status VARCHAR(50) NOT NULL DEFAULT 'pendente',
                    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    aceito_em DATETIME NULL,
                    coletado_em DATETIME NULL,
                    entregue_em DATETIME NULL,
                    cancelado_em DATETIME NULL,
                    entregador_nome VARCHAR(255) DEFAULT '',
                    motivo_cancelamento VARCHAR(500) DEFAULT '',
                    cliente_lat DECIMAL(10,7) DEFAULT NULL,
                    cliente_lng DECIMAL(10,7) DEFAULT NULL
                )
                """
            )
            # Garante colunas adicionadas em versões posteriores (idempotente)
            for col, tipo in [
                ("motivo_cancelamento", "VARCHAR(500) DEFAULT ''"),
                ("cliente_lat", "DECIMAL(10,7) DEFAULT NULL"),
                ("cliente_lng", "DECIMAL(10,7) DEFAULT NULL"),
            ]:
                cursor.execute(f"SHOW COLUMNS FROM `tb_entregas_{c}` LIKE '{col}'")
                if not cursor.fetchone():
                    cursor.execute(f"ALTER TABLE `tb_entregas_{c}` ADD COLUMN `{col}` {tipo}")
            conn.commit()
        finally:
            cursor.close()


def listar_entregadores(cnpj: str) -> list[dict]:
    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    with connection() as conn:
        cursor = conn.cursor(dictionary=True)
        try:
            cursor.execute(f"SELECT * FROM `tb_entregadores_{c}` ORDER BY nome")
            return cursor.fetchall() or []
        finally:
            cursor.close()


def criar_entregador(cnpj: str, nome: str, telefone: str = "", senha: str = "") -> dict:
    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    with connection() as conn:
        cursor = conn.cursor(dictionary=True)
        try:
            cursor.execute(
                f"INSERT INTO `tb_entregadores_{c}` (nome, telefone, senha) VALUES (%s, %s, %s)",
                (nome, telefone, senha),
            )
            conn.commit()
            return {"id": cursor.lastrowid, "nome": nome, "telefone": telefone}
        finally:
            cursor.close()


def atualizar_entregador(cnpj: str, entregador_id: int, **fields) -> bool:
    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    allowed = {"nome", "telefone", "email", "senha", "ativo"}
    sets = []
    params = []
    for k, v in fields.items():
        if k in allowed:
            sets.append(f"{k}=%s")
            params.append(v)
    if not sets:
        return False
    params.append(entregador_id)
    with connection() as conn:
        cursor = conn.cursor()
        try:
            cursor.execute(
                f"UPDATE `tb_entregadores_{c}` SET {', '.join(sets)} WHERE id=%s",
                params,
            )
            conn.commit()
            return cursor.rowcount > 0
        finally:
            cursor.close()


def remover_entregador(cnpj: str, entregador_id: int) -> bool:
    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    with connection() as conn:
        cursor = conn.cursor()
        try:
            cursor.execute(f"DELETE FROM `tb_entregadores_{c}` WHERE id=%s", (entregador_id,))
            conn.commit()
            return cursor.rowcount > 0
        finally:
            cursor.close()


def listar_entregas(cnpj: str, status: str | None = None) -> list[dict]:
    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    with connection() as conn:
        cursor = conn.cursor(dictionary=True)
        try:
            if status:
                cursor.execute(
                    f"SELECT * FROM `tb_entregas_{c}` WHERE status=%s ORDER BY criado_em DESC",
                    (status,),
                )
            else:
                cursor.execute(
                    f"SELECT * FROM `tb_entregas_{c}` ORDER BY criado_em DESC LIMIT 200"
                )
            rows = cursor.fetchall() or []
            result = []
            for r in rows:
                for campo in ("criado_em", "aceito_em", "coletado_em", "entregue_em", "cancelado_em"):
                    if r.get(campo):
                        try:
                            r[campo] = r[campo].isoformat()
                        except Exception:
                            pass
                result.append(r)
            return result
        finally:
            cursor.close()


def criar_entrega(cnpj: str, dados: dict) -> dict:
    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    with connection() as conn:
        cursor = conn.cursor(dictionary=True)
        try:
            cursor.execute(
                f"""
                INSERT INTO `tb_entregas_{c}`
                (entregador_id, pedido_id, pedido_descricao, cliente_nome, cliente_endereco,
                 cliente_cidade, cliente_uf, cliente_cep, valor_total, entregador_nome)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    dados.get("entregador_id"),
                    dados.get("pedido_id"),
                    dados.get("pedido_descricao", ""),
                    dados.get("cliente_nome", ""),
                    dados.get("cliente_endereco", ""),
                    dados.get("cliente_cidade", ""),
                    dados.get("cliente_uf", ""),
                    dados.get("cliente_cep", ""),
                    dados.get("valor_total", 0),
                    dados.get("entregador_nome", ""),
                ),
            )
            conn.commit()
            return {"id": cursor.lastrowid, **dados, "status": "pendente"}
        finally:
            cursor.close()


def obter_entrega_por_pedido(cnpj: str, pedido_id: int) -> dict | None:
    """Retorna a entrega (mais recente, não cancelada) vinculada a um pedido de venda."""
    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    with connection() as conn:
        cursor = conn.cursor(dictionary=True)
        try:
            cursor.execute(
                f"SELECT * FROM `tb_entregas_{c}` WHERE pedido_id=%s ORDER BY criado_em DESC LIMIT 5",
                (pedido_id,),
            )
            rows = cursor.fetchall() or []
        finally:
            cursor.close()
    for r in rows:
        # Prefere a entrega ainda ativa; senão, a mais recente
        if r.get("status") not in ("cancelada",):
            entrega = r
            break
    else:
        entrega = rows[0] if rows else None
    if not entrega:
        return None
    for campo in ("criado_em", "aceito_em", "coletado_em", "entregue_em", "cancelado_em"):
        if entrega.get(campo):
            try:
                entrega[campo] = entrega[campo].isoformat()
            except Exception:
                pass
    return {"entrega": entrega, "entregador_id": entrega.get("entregador_id"), "entregador_nome": entrega.get("entregador_nome")}


def atribuir_entregador_da_entrega(cnpj: str, entrega_id: int, entregador_id: int | None) -> dict | None:
    """Troca ou remove o entregador de uma entrega já existente. Não cria outra linha."""
    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    with connection() as conn:
        cursor = conn.cursor(dictionary=True)
        try:
            cursor.execute(f"SELECT id FROM `tb_entregas_{c}` WHERE id=%s", (entrega_id,))
            if not cursor.fetchone():
                return None
            nome = ""
            eid = None
            if entregador_id:
                cursor.execute(
                    f"SELECT id, nome FROM `tb_entregadores_{c}` WHERE id=%s",
                    (entregador_id,),
                )
                ent = cursor.fetchone()
                if not ent:
                    raise ValueError("Entregador não encontrado")
                eid = ent.get("id")
                nome = ent.get("nome") or ""
                cursor.execute(
                    f"UPDATE `tb_entregas_{c}` SET entregador_id=%s, entregador_nome=%s WHERE id=%s",
                    (eid, nome, entrega_id),
                )
            else:
                cursor.execute(
                    f"UPDATE `tb_entregas_{c}` SET entregador_id=NULL, entregador_nome='' WHERE id=%s",
                    (entrega_id,),
                )
            conn.commit()
            return {"entrega_id": entrega_id, "entregador_id": eid, "entregador_nome": nome}
        finally:
            cursor.close()


def atualizar_status_entrega(cnpj: str, entrega_id: int, status: str) -> bool:
    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    campo_data = {
        "aceita": "aceito_em",
        "em_transito": "coletado_em",
        "entregue": "entregue_em",
        "cancelada": "cancelado_em",
    }.get(status)

    with connection() as conn:
        cursor = conn.cursor()
        try:
            if campo_data:
                cursor.execute(
                    f"UPDATE `tb_entregas_{c}` SET status=%s, {campo_data}=NOW() WHERE id=%s",
                    (status, entrega_id),
                )
            else:
                cursor.execute(
                    f"UPDATE `tb_entregas_{c}` SET status=%s WHERE id=%s",
                    (status, entrega_id),
                )
            conn.commit()
            return cursor.rowcount > 0
        finally:
            cursor.close()


def salvar_localizacao(cnpj: str, entregador_id: int, lat: float, lng: float) -> dict:
    """Salva a localização atual de um entregador (tabela de rastreamento)."""
    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    with connection() as conn:
        cursor = conn.cursor(dictionary=True)
        try:
            # Cria tabela de localização se não existir
            cursor.execute(
                f"""
                CREATE TABLE IF NOT EXISTS `tb_localizacao_{c}` (
                    id INT AUTO_INCREMENT PRIMARY KEY,
                    entregador_id INT NOT NULL,
                    lat DECIMAL(10,7) NOT NULL,
                    lng DECIMAL(10,7) NOT NULL,
                    precisao DECIMAL(8,2) DEFAULT NULL,
                    velocidade DECIMAL(8,2) DEFAULT NULL,
                    criado_em DATETIME NOT NULL,
                    INDEX idx_entregador (entregador_id)
                )
                """
            )
            now = datetime.now()
            cursor.execute(
                f"INSERT INTO `tb_localizacao_{c}` (entregador_id, lat, lng, precisao, velocidade, criado_em) VALUES (%s, %s, %s, %s, %s, %s)",
                (entregador_id, lat, lng, None, None, now),
            )
            conn.commit()
            return {"entregador_id": entregador_id, "lat": lat, "lng": lng, "criado_em": now.isoformat()}
        finally:
            cursor.close()


def obter_ultima_localizacao(cnpj: str, entregador_id: int) -> dict | None:
    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    with connection() as conn:
        cursor = conn.cursor(dictionary=True)
        try:
            cursor.execute(
                """
                SELECT * FROM information_schema.tables
                WHERE table_schema = DATABASE() AND table_name = %s
                """,
                (f"tb_localizacao_{c}",),
            )
            if not cursor.fetchone():
                return None
            cursor.execute(
                f"SELECT * FROM `tb_localizacao_{c}` WHERE entregador_id=%s ORDER BY id DESC LIMIT 1",
                (entregador_id,),
            )
            r = cursor.fetchone()
            if r:
                try:
                    if r.get("criado_em"):
                        r["criado_em"] = r["criado_em"].isoformat()
                except Exception:
                    pass
            return r
        finally:
            cursor.close()


def listar_localizacoes(cnpj: str) -> list[dict]:
    """Retorna a última localização de cada entregador."""

    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    # Limpeza de registros antigos (ultima semana) - best effort, ignora deadlocks
    try:
        with connection() as conn:
            cur = conn.cursor()
            try:
                cur.execute(f"DELETE FROM `tb_localizacao_{c}` WHERE criado_em < (NOW() - INTERVAL 7 DAY)")
                conn.commit()
            finally:
                cur.close()
    except Exception:
        pass
    entregadores = listar_entregadores(cnpj)
    result = []
    for e in entregadores:
        loc = obter_ultima_localizacao(cnpj, e["id"])
        result.append({
            "entregador": e,
            "localizacao": loc,
        })
    return result


def _geolocalizar_destino(endereco: str, cidade: str, uf: str, cep: str) -> dict | None:
    """Geolocaliza um endereço de cliente a partir dos dados da entrega."""
    if not endereco:
        return None
    query = _montar_query({"endereco": endereco, "cidade": cidade, "uf": uf, "cep": cep})
    if not query:
        return None
    return geocodificar(query)


def geolocalizar_entrega(cnpj: str, entrega_id: int) -> dict | None:
    """Retorna a localização (lat/lng) do destino de uma entrega específica."""
    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    entregas = listar_entregas(cnpj)
    en = next((e for e in entregas if e.get("id") == entrega_id), None)
    if not en:
        return None
    geo = _geolocalizar_destino(
        en.get("cliente_endereco", ""),
        en.get("cliente_cidade", ""),
        en.get("cliente_uf", ""),
        en.get("cliente_cep", ""),
    )
    return {"lat": geo["lat"] if geo else None, "lng": geo["lng"] if geo else None}


OSRM_URL = "https://router.project-osrm.org/route/v1/driving"
OSRM_TABLE_URL = "https://router.project-osrm.org/table/v1/driving"


def _rota_osrm(origem_lat: float, origem_lng: float, destino_lat: float, destino_lng: float,
               timeout: float = 8.0) -> list[tuple[float, float]] | None:
    r = _rota_osrm_completa(origem_lat, origem_lng, destino_lat, destino_lng, timeout=timeout)
    return r[0] if r else None


def _rota_osrm_completa(origem_lat: float, origem_lng: float, destino_lat: float,
                        destino_lng: float, timeout: float = 8.0):
    """Calcula a rota por estradas usando a API pública do OSRM.
    Retorna lista de pontos [lat, lng] ou None se falhar (caller faz fallback para linha reta)."""
    try:
        # API OSRM espera lng,lat
        coords = f"{origem_lng},{origem_lat};{destino_lng},{destino_lat}"
        url = f"{OSRM_URL}/{coords}?overview=full&geometries=geojson"
        resp = requests.get(url, timeout=timeout, headers={"User-Agent": "JBFER-Dashboard/1.0"})
        if resp.status_code != 200:
            return None
        data = resp.json()
        if data.get("code") != "Ok" or not data.get("routes"):
            return None
        # GeoJSON: coordinates é [[lng, lat], ...]
        rota0 = data["routes"][0]
        coords_geo = rota0["geometry"]["coordinates"]
        pts = [(round(float(c[1]), 6), round(float(c[0]), 6)) for c in coords_geo]
        km = float(rota0.get("distance", 0) or 0) / 1000.0
        return pts, km
    except Exception:
        return None


def _rota_osrm_detalhada(origem_lat, origem_lng, destino_lat, destino_lng,
                         timeout=8.0):
    """Rota roteada com geometria, distancia (km) e duracao (min)."""
    try:
        coords = f"{origem_lng},{origem_lat};{destino_lng},{destino_lat}"
        url = f"{OSRM_URL}/{coords}?overview=full&geometries=geojson&steps=false"
        resp = requests.get(url, timeout=timeout, headers={"User-Agent": "JBFER-Dashboard/1.0"})
        if resp.status_code != 200:
            return None
        data = resp.json()
        if data.get("code") != "Ok" or not data.get("routes"):
            return None
        rota0 = data["routes"][0]
        coords_geo = rota0["geometry"]["coordinates"]
        pts = [(round(float(c[1]), 6), round(float(c[0]), 6)) for c in coords_geo]
        km = float(rota0.get("distance", 0) or 0) / 1000.0
        dur = float(rota0.get("duration", 0) or 0) / 60.0
        return {"pontos": [[la, ln] for la, ln in pts], "km": round(km, 2), "min": round(dur, 1)}
    except Exception:
        return None


def _rota_osrm_alternativas(origem_lat, origem_lng, destino_lat, destino_lng,
                            timeout=8.0, max_alt=3):
    """Rotas alternativas (caminhos possiveis), cada uma com geometria, km e min."""
    try:
        coords = f"{origem_lng},{origem_lat};{destino_lng},{destino_lat}"
        url = (f"{OSRM_URL}/{coords}?overview=full&geometries=geojson"
               f"&steps=false&alternatives=true")
        resp = requests.get(url, timeout=timeout, headers={"User-Agent": "JBFER-Dashboard/1.0"})
        if resp.status_code != 200:
            return None
        data = resp.json()
        if data.get("code") != "Ok" or not data.get("routes"):
            return None
        rotas = []
        # routes[0] é a rota principal (a mais curta, igual à rota normal).
        # Só devolvemos as alternativas de verdade para não duplicar a principal.
        for rota in data["routes"][1:max_alt + 1]:
            coords_geo = rota["geometry"]["coordinates"]
            pts = [(round(float(c[1]), 6), round(float(c[0]), 6)) for c in coords_geo]
            km = float(rota.get("distance", 0) or 0) / 1000.0
            dur = float(rota.get("duration", 0) or 0) / 60.0
            rotas.append({
                "pontos": [[la, ln] for la, ln in pts],
                "km": round(km, 2),
                "min": round(dur, 1),
            })
        return rotas or None
    except Exception:
        return None


def _rota_pontos(origem, destino) -> list[list[float]]:
    """Retorna os pontos da rota (por estradas via OSRM, com fallback para linha reta)."""
    if origem and destino:
        rota = _rota_osrm(origem["lat"], origem["lng"], destino["lat"], destino["lng"])
        if rota:
            return [[lat, lng] for lat, lng in rota]
    # Fallback: linha reta
    return [[origem["lat"], origem["lng"]], [destino["lat"], destino["lng"]]]


def listar_rotas(cnpj: str) -> list[dict]:
    """Retorna as rotas: para cada entregador localizado, as vendas/entregas
    ativas atribuídas a ele, com as coordenadas dos destinos."""
    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    entregadores = listar_entregadores(cnpj)
    entregas = listar_entregas(cnpj)  # todas, para associar por entregador

    # Coordenadas da loja (para distancia)
    loja_lat, loja_lng = None, None
    try:
        from app.services.vendas_service import obter_loja
        loja = obter_loja(cnpj)
        if loja:
            loja_lat = loja.get("lat")
            loja_lng = loja.get("lng")
    except Exception:
        pass

    rotas = []
    for e in entregadores:
        loc = obter_ultima_localizacao(cnpj, e["id"])
        # Entregas ativas (não entregues/canceladas) deste entregador
        entregas_entregador = [
            en for en in entregas
            if en.get("entregador_id") == e["id"]
            and en.get("status") not in ("entregue", "cancelada")
        ]
        destinos = []
        origem = None
        if loc and loc.get("lat") is not None and loc.get("lng") is not None:
            origem = {"lat": float(loc["lat"]), "lng": float(loc["lng"])}
        for en in entregas_entregador:
            geo = _geolocalizar_destino(
                en.get("cliente_endereco", ""),
                en.get("cliente_cidade", ""),
                en.get("cliente_uf", ""),
                en.get("cliente_cep", ""),
            )
            destino = {"lat": geo["lat"] if geo else None, "lng": geo["lng"] if geo else None}
            rota = []
            km_rota = None
            min_rota = None
            if origem and destino["lat"] is not None and destino["lng"] is not None:
                det = _rota_osrm_detalhada(origem["lat"], origem["lng"],
                                           destino["lat"], destino["lng"])
                if det:
                    rota = det["pontos"]
                    km_rota = det["km"]
                    min_rota = det["min"]
                else:
                    rota = [[origem["lat"], origem["lng"]],
                            [destino["lat"], destino["lng"]]]
                    km_rota = round(haversine_km(
                        origem["lat"], origem["lng"],
                        destino["lat"], destino["lng"]), 2)
            # Distancia da loja
            distancia_loja = None
            if loja_lat is not None and loja_lng is not None and destino["lat"] is not None and destino["lng"] is not None:
                distancia_loja = round(haversine_km(loja_lat, loja_lng, destino["lat"], destino["lng"]), 2)
            destinos.append({
                "entrega_id": en.get("id"),
                "pedido_id": en.get("pedido_id"),
                "cliente": en.get("cliente_nome") or "Cliente",
                "endereco": en.get("cliente_endereco", ""),
                "cidade": en.get("cliente_cidade", ""),
                "uf": en.get("cliente_uf", ""),
                "produto": en.get("pedido_descricao", ""),
                "valor": en.get("valor_total", 0),
                "status": en.get("status", "pendente"),
                "lat": destino["lat"],
                "lng": destino["lng"],
                "rota": rota,
                "distancia_loja_km": distancia_loja,
                "distancia_km": km_rota,
                "duracao_min": min_rota,
            })
        rotas.append({
            "entregador": e,
            "localizacao": loc,
            "destinos": destinos,
        })

    # Entregas ativas sem entregador também entram no mapa.
    sem_entregador = [
        en for en in entregas
        if not en.get("entregador_id")
        and en.get("status") not in ("entregue", "cancelada")
    ]
    if sem_entregador:
        destinos = []
        for en in sem_entregador:
            geo = _geolocalizar_destino(
                en.get("cliente_endereco", ""),
                en.get("cliente_cidade", ""),
                en.get("cliente_uf", ""),
                en.get("cliente_cep", ""),
            )
            lat = geo["lat"] if geo else None
            lng = geo["lng"] if geo else None
            distancia_loja = None
            if loja_lat is not None and loja_lng is not None and lat is not None and lng is not None:
                distancia_loja = round(haversine_km(loja_lat, loja_lng, lat, lng), 2)
            destinos.append({
                "entrega_id": en.get("id"),
                "pedido_id": en.get("pedido_id"),
                "cliente": en.get("cliente_nome") or "Cliente",
                "endereco": en.get("cliente_endereco", ""),
                "cidade": en.get("cliente_cidade", ""),
                "uf": en.get("cliente_uf", ""),
                "produto": en.get("pedido_descricao", ""),
                "valor": en.get("valor_total", 0),
                "status": en.get("status", "pendente"),
                "lat": lat,
                "lng": lng,
                "rota": [],
                "distancia_loja_km": distancia_loja,
            })
        rotas.append({
            "entregador": {"id": None, "nome": ""},
            "localizacao": None,
            "destinos": destinos,
        })
    return rotas


# ---- Rota otimizada (ordem mais curta de visita) ----
# CRIADO EM: 12/10/2026 - TSP (vizinho mais proximo + 2-opt) sobre destinos
# geolocalizados; geometria por estradas via OSRM (best-effort, cai p/ reta).

def haversine_km(lat1, lng1, lat2, lng2):
    """Distancia em km (linha reta) entre dois pontos. Puro."""
    p1 = math.radians(float(lat1))
    p2 = math.radians(float(lat2))
    dp = math.radians(float(lat2) - float(lat1))
    dl = math.radians(float(lng2) - float(lng1))
    a = (math.sin(dp / 2) ** 2
         + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2)
    return 2 * 6371.0 * math.asin(math.sqrt(a))


def _ordenar_por_matriz(matriz):
    """TSP (vizinho mais proximo + 2-opt) sobre a matriz de distancias.

    `matriz[i][j]` e a distancia (km) do ponto i para o ponto j. O indice 0 e
    a origem (fixa). Retorna a lista de indices de visita sem o 0 (ex.:
    [3, 1, 2] = origem -> 3 -> 1 -> 2).
    """
    n = len(matriz)
    if n <= 1:
        return []
    def _d(a, b):
        v = matriz[a][b]
        return v if v is not None else float('inf')
    visitado = [False] * n
    ordem = [0]
    visitado[0] = True
    for _ in range(n - 1):
        ult = ordem[-1]
        melhor, melhor_d = -1, None
        for i in range(1, n):
            if visitado[i]:
                continue
            d = _d(ult, i)
            if melhor_d is None or d < melhor_d:
                melhor, melhor_d = i, d
        if melhor == -1:
            break
        ordem.append(melhor)
        visitado[melhor] = True
    def _tot(oo):
        s = 0.0
        for a, b in zip(oo, oo[1:]):
            d = _d(a, b)
            if d == float('inf'):
                return float('inf')
            s += d
        return s
    melhor_d = _tot(ordem)
    mudou = True
    while mudou:
        mudou = False
        for i in range(1, len(ordem) - 1):
            for k in range(i + 1, len(ordem)):
                nova = ordem[:i] + ordem[i:k + 1][::-1] + ordem[k + 1:]
                d = _tot(nova)
                if d < melhor_d - 1e-9:
                    ordem, melhor_d = nova, d
                    mudou = True
    return ordem[1:]


def _osrm_matriz(pts):
    """Matriz de distancias (km) e duracoes (min) via OSRM table.

    Retorna (matriz_km, matriz_min) ou None se o servico falhar.
    `pts` e a lista de dicionarios com lat/lng; o indice 0 e a origem.
    """
    if len(pts) < 2:
        return None
    coords = ";".join(f"{p['lng']},{p['lat']}" for p in pts)
    url = f"{OSRM_TABLE_URL}/{coords}?annotations=distance,duration"
    try:
        resp = requests.get(url, timeout=10, headers={"User-Agent": "JBFER-Dashboard/1.0"})
        if resp.status_code != 200:
            return None
        data = resp.json()
        if data.get("code") != "Ok":
            return None
        dist = data.get("distances")
        dur = data.get("durations")
        if not dist:
            return None
        km = [[(d / 1000.0) if d is not None else None for d in row] for row in dist]
        mn = [[(d / 60.0) if d is not None else None for d in row] for row in (dur or [])]
        return km, mn
    except Exception:
        return None


def _ponto_valido(lat, lng):
    try:
        la, ln = float(lat), float(lng)
    except (TypeError, ValueError):
        return None
    if la == 0 and ln == 0:
        return None
    return {"lat": la, "lng": ln}


def otimizar_rota_entregas(cnpj, origem=None, entregador_id=None,
                           entrega_ids=None, paradas=None, voltar_origem=False):
    """Monta a rota otimizada: geolocaliza, ordena e traca por estradas."""
    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    org = _ponto_valido((origem or {}).get("lat"), (origem or {}).get("lng"))
    if not org and entregador_id:
        loc = obter_ultima_localizacao(cnpj, int(entregador_id))
        if loc:
            org = _ponto_valido(loc.get("lat"), loc.get("lng"))
    if not org:
        try:
            from app.services.vendas_service import obter_loja
            loja = obter_loja(cnpj) or {}
            org = _ponto_valido(loja.get("lat"), loja.get("lng"))
        except Exception:
            org = None
    if not org:
        raise ValueError("Sem ponto de partida: entregador sem GPS e loja sem coordenadas")
    ids = set()
    for i in (entrega_ids or []):
        try:
            ids.add(int(i))
        except (TypeError, ValueError):
            continue
    if not ids and not paradas:
        raise ValueError("entrega_ids vazios")
    pts, sem_geo = [], []
    vistos = set()
    for p in paradas or []:
        try:
            eid = int(p.get("entrega_id"))
        except (TypeError, ValueError):
            continue
        if ids and eid not in ids:
            continue
        coord = _ponto_valido(p.get("lat"), p.get("lng"))
        if not coord:
            sem_geo.append(eid)
            continue
        pts.append({
            "entrega_id": eid,
            "cliente": p.get("cliente") or "Cliente",
            "endereco": p.get("endereco") or "",
            **coord,
        })
        vistos.add(eid)
    if ids - vistos:
        entregas = listar_entregas(cnpj)
        alvos = [e for e in entregas
                 if int(e.get("id") or 0) in (ids - vistos)
                 and e.get("status") not in ("entregue", "cancelada")]
        for e in alvos:
            try:
                geo = _geolocalizar_destino(
                    e.get("cliente_endereco", ""), e.get("cliente_cidade", ""),
                    e.get("cliente_uf", ""), e.get("cliente_cep", ""))
            except Exception:
                geo = None
            coord = _ponto_valido((geo or {}).get("lat"), (geo or {}).get("lng"))
            if coord:
                pts.append({"entrega_id": e.get("id"),
                            "cliente": e.get("cliente_nome") or "Cliente",
                            "endereco": e.get("cliente_endereco", ""),
                            **coord})
            else:
                sem_geo.append(e.get("id"))
    if not pts:
        raise ValueError("nenhum destino geolocalizado")

    # Ordena pela distância ROTEADA (matriz OSRM), não pela linha reta.
    todos = [org] + pts
    resultado = _osrm_matriz(todos)
    roteada = resultado is not None
    if not resultado:
        matriz = [
            [haversine_km(a["lat"], a["lng"], b["lat"], b["lng"]) for b in todos]
            for a in todos
        ]
        matriz_min = [[None] * len(todos) for _ in todos]
    else:
        matriz, matriz_min = resultado
        for i in range(len(matriz)):
            for j in range(len(matriz[i])):
                if matriz[i][j] is None:
                    matriz[i][j] = haversine_km(
                        todos[i]["lat"], todos[i]["lng"],
                        todos[j]["lat"], todos[j]["lng"])
                    roteada = False

    ordem = _ordenar_por_matriz(matriz)
    paradas, geometria, total, total_min = [], [], 0.0, 0.0
    ant_idx = 0
    ant = org
    for n, idx in enumerate(ordem, 1):
        p = todos[idx]
        d = matriz[ant_idx][idx]
        dm = matriz_min[ant_idx][idx] if matriz_min else None
        # Geometria por estradas (best-effort). A distancia reportada vem da matriz.
        r = _rota_osrm_completa(ant["lat"], ant["lng"], p["lat"], p["lng"],
                                timeout=4.0)
        if r:
            trecho = r[0]
            if geometria:
                trecho = trecho[1:]
            geometria += [[la, ln] for la, ln in trecho]
        else:
            geometria += [[ant["lat"], ant["lng"]], [p["lat"], p["lng"]]]
        total += d
        if dm is not None:
            total_min += dm
        paradas.append({"n": n, "entrega_id": p["entrega_id"],
                        "cliente": p["cliente"], "endereco": p["endereco"],
                        "lat": p["lat"], "lng": p["lng"],
                        "km_etapa": round(d, 2),
                        "min_etapa": round(dm, 1) if dm is not None else None})
        ant = p
        ant_idx = idx
    if voltar_origem and pts:
        d = matriz[ant_idx][0]
        dm = matriz_min[ant_idx][0] if matriz_min else None
        r = _rota_osrm_completa(ant["lat"], ant["lng"], org["lat"], org["lng"],
                                timeout=4.0)
        if r:
            geometria += [[la, ln] for la, ln in r[0][1:]]
        else:
            geometria += [[org["lat"], org["lng"]]]
        total += d
        if dm is not None:
            total_min += dm
    return {"origem": org, "ordem": paradas,
            "distancia_km": round(total, 2),
            "duracao_min": round(total_min, 1) if total_min else None,
            "km_roteada": roteada,
            "geometria": geometria,
            "nao_geolocalizadas": sem_geo,
            "voltar_origem": bool(voltar_origem)}


def rotas_alternativas_entrega(cnpj, entrega_id, max_alt=3):
    """Caminhos alternativos (roteados) do entregador/loja ate a entrega."""
    c = _cnpj_limpo(cnpj)
    _garantir_tabelas(cnpj)
    entregas = listar_entregas(cnpj)
    en = next((e for e in entregas if int(e.get("id") or 0) == int(entrega_id)), None)
    if not en:
        return None
    try:
        geo = _geolocalizar_destino(
            en.get("cliente_endereco", ""), en.get("cliente_cidade", ""),
            en.get("cliente_uf", ""), en.get("cliente_cep", ""))
    except Exception:
        geo = None
    if not geo or geo.get("lat") is None or geo.get("lng") is None:
        return {"erro": "sem_geo"}
    origem = None
    if en.get("entregador_id"):
        loc = obter_ultima_localizacao(cnpj, int(en["entregador_id"]))
        if loc:
            origem = _ponto_valido(loc.get("lat"), loc.get("lng"))
    if not origem:
        try:
            from app.services.vendas_service import obter_loja
            loja = obter_loja(cnpj) or {}
            origem = _ponto_valido(loja.get("lat"), loja.get("lng"))
        except Exception:
            origem = None
    if not origem:
        return {"erro": "sem_origem"}
    alts = _rota_osrm_alternativas(
        origem["lat"], origem["lng"],
        float(geo["lat"]), float(geo["lng"]), max_alt=max_alt)
    if not alts:
        return None
    return {
        "origem": origem,
        "destino": {"lat": float(geo["lat"]), "lng": float(geo["lng"])},
        "alternativas": alts,
    }
