import { Fragment, useEffect, useRef, useState } from 'react'
import api from '../api/client'
import { MapContainer, TileLayer, Marker, Popup, Tooltip, CircleMarker, Polyline, useMap } from 'react-leaflet'
import L from 'leaflet'
import { Topbar } from '../components/Topbar'
import { Loader, formatDate, formatBRL } from '../components/utils'
import { Radio, Store, Route } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'

const customIcon = (color = '#6366f1') =>
  L.divIcon({
    className: 'custom-marker',
    html: `<div style="width:34px;height:34px;border-radius:50%;background:${color};border:3px solid #fff;box-shadow:0 4px 12px rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:13px;">🚚</div>`,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    popupAnchor: [0, -18],
  })

// Marker da loja
const lojaIcon = () =>
  L.divIcon({
    className: 'custom-marker',
    html: `<div style="width:34px;height:34px;border-radius:50%;background:#f59e0b;border:3px solid #fff;box-shadow:0 4px 12px rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:16px;">🏢</div>`,
    iconSize: [34, 34],
    iconAnchor: [17, 17],
    popupAnchor: [0, -18],
  })

// Marker numerado da rota otimizada
const numeroIcon = (n) =>
  L.divIcon({
    className: 'custom-marker',
    html: `<div style="width:30px;height:30px;border-radius:50%;background:#1d4ed8;border:3px solid #fff;box-shadow:0 4px 12px rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center;color:#fff;font-weight:800;font-size:14px;">${n}</div>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    popupAnchor: [0, -16],
  })

// Marker para os destinos das rotas (entregas) — diferente das vendas
const destinoIcon = () =>
  L.divIcon({
    className: 'custom-marker',
    html: `<div style="width:26px;height:26px;border-radius:50%;background:#0d9488;border:3px solid #fff;box-shadow:0 4px 12px rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;color:#fff;font-weight:700;font-size:13px;">📦</div>`,
    iconSize: [26, 26],
    iconAnchor: [13, 13],
    popupAnchor: [0, -15],
  })

// Rótulo de distância/tempo colado na linha (como no Google Maps)
const rotuloIcon = (texto) =>
  L.divIcon({
    className: 'rotulo-rota',
    html: `<span>${texto}</span>`,
    iconSize: [0, 0],
    iconAnchor: [0, 0],
  })

function fmtRota(km, min) {
  if (km == null && min == null) return ''
  let s = ''
  if (km != null) s += Number(km).toLocaleString('pt-BR') + ' km'
  if (min != null && Number(min) > 0) s += (s ? ' · ' : '') + Math.round(Number(min)) + ' min'
  return s
}

function pontoMedio(positions) {
  if (!positions || positions.length < 2) return null
  return positions[Math.floor(positions.length / 2)]
}

// Cores no estilo Google Maps
const ROTA_COR = '#1a73e8'      // azul escuro (rota principal)
const ROTA_BORDA = '#000000'    // contorno preto
const ALT_COR = '#aecbfa'       // azul claro (alternativas)
const ALT_BORDA = '#1a73e8'     // contorno azul escuro

// Polyline com contorno (borda) + miolo, como no Google Maps
function PolylineRota({ positions, cor, corBorda, peso = 7, pesoBorda = 13, dash, opacity = 1 }) {
  return (
    <>
      <Polyline
        positions={positions}
        pathOptions={{ color: corBorda, weight: pesoBorda, opacity: opacity, dashArray: dash, lineCap: 'round', lineJoin: 'round' }}
      />
      <Polyline
        positions={positions}
        pathOptions={{ color: cor, weight: peso, opacity: opacity, dashArray: dash, lineCap: 'round', lineJoin: 'round' }}
      />
    </>
  )
}

// Marker que abre o popup automaticamente quando "aberto" é true
function AutoOpenMarker({ position, icon, aberto, onOpen, children }) {
  const ref = useRef(null)
  useEffect(() => {
    if (!aberto) return
    const tries = setInterval(() => {
      if (ref.current) {
        clearInterval(tries)
        try { ref.current.openPopup() } catch (e) { console.error(e) }
      }
    }, 120)
    const stop = setTimeout(() => clearInterval(tries), 8000)
    return () => { clearInterval(tries); clearTimeout(stop) }
  }, [aberto])
  // Reset when popup closes
  useEffect(() => {
    const marker = ref.current
    if (!marker) return
    const handler = () => { if (onOpen) onOpen() }
    marker.on('popupclose', handler)
    return () => { marker.off('popupclose', handler) }
  }, [aberto, onOpen])
  return (
    <Marker ref={ref} position={position} icon={icon}>
      {children}
    </Marker>
  )
}

// Centraliza o mapa na posição do entregador selecionado (só quando muda)
function FlyTo({ pos }) {
  const map = useMap()
  const lastKeyRef = useRef(null)
  useEffect(() => {
    if (!pos) return
    const key = pos[0].toFixed(6) + ',' + pos[1].toFixed(6)
    if (lastKeyRef.current === key) return
    lastKeyRef.current = key
    map.flyTo(pos, 15, { duration: 1 })
  }, [pos, map])
  return null
}

// Captura a instancia do mapa para uso fora de componentes filho
function MapCapture({ mapRef }) {
  const m = useMap()
  useEffect(() => { mapRef.current = m }, [m, mapRef])
  return null
}

// Enquadra as entregas dos entregadores marcados (repete quando a seleção muda)
function FitSelecao({ pontos, chave }) {
  const map = useMap()
  const last = useRef('')
  useEffect(() => {
    if (!chave || !pontos || pontos.length === 0) return
    if (last.current === chave) return
    last.current = chave
    const timer = setTimeout(() => {
      try {
        map.invalidateSize()
        const bounds = L.latLngBounds(pontos.map((p) => [Number(p[0]), Number(p[1])]))
        map.fitBounds(bounds, { padding: [70, 70], maxZoom: 16 })
      } catch { /* ignora bounds inválidos */ }
    }, 250)
    return () => clearTimeout(timer)
  }, [chave, pontos, map])
  return null
}

function ConteudoPopupEntrega({ dest, entregadorNome, onAtribuir }) {
  const endereco = [dest.endereco, [dest.cidade, dest.uf].filter(Boolean).join('/')].filter(Boolean).join(' — ')
  const rotaTxt = fmtRota(dest.distancia_km, dest.duracao_min)
  return (
    <div style={{ minWidth: 210, maxWidth: 260, fontSize: 12, lineHeight: 1.45 }}>
      <strong>{dest.cliente || 'Entrega'}</strong>
      {dest.produto ? <div>{dest.produto}</div> : null}
      {endereco ? <div>{endereco}</div> : null}
      <div className="text-muted">→ {entregadorNome || 'Sem entregador'} · {dest.status || 'pendente'}</div>
      {rotaTxt ? <div className="fw-700" style={{ marginTop: 2 }}>🚗 {rotaTxt}</div> : null}
      {dest.valor != null && dest.valor !== '' ? (
        <div className="fw-700" style={{ color: 'var(--success)', marginTop: 2 }}>{formatBRL(dest.valor)}</div>
      ) : null}
      <button
        type="button"
        className="btn btn-primary"
        style={{ marginTop: 8, width: '100%', padding: '6px 8px', fontSize: 12 }}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
          onAtribuir()
        }}
      >
        Trocar entregador
      </button>
    </div>
  )
}

export function Rastreamento() {
  const [dados, setDados] = useState([])
  const [vendas, setVendas] = useState([])
  const [loja, setLoja] = useState(null)
  const [rotas, setRotas] = useState([])
  const [rotasVersao, setRotasVersao] = useState(0)
  const [otimizada, setOtimizada] = useState(null)
  const [otimizando, setOtimizando] = useState(false)
  const [otimId, setOtimId] = useState('')
  const [cadastrados, setCadastrados] = useState([])
  const [marcados, setMarcados] = useState([])
  const [atribuicao, setAtribuicao] = useState(null)
  const [atribEntregadorId, setAtribEntregadorId] = useState('')
  const [atribAviso, setAtribAviso] = useState(null)
  const [atribSalvando, setAtribSalvando] = useState(false)
  const [alternativasMap, setAlternativasMap] = useState({})
  const [mostrarRotas, setMostrarRotas] = useState(true)
  const [mostrarAlternativas, setMostrarAlternativas] = useState(false)
  const [corRota, setCorRota] = useState('#1a73e8')
  const [dashedRota, setDashedRota] = useState(false)
  const [corPorEntregador, setCorPorEntregador] = useState(false)
  const [selecionadoId, setSelecionadoId] = useState(null)
  const [popupTarget, setPopupTarget] = useState(null)
  const [loading, setLoading] = useState(true)
  const [atualizado, setAtualizado] = useState(null)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const intervalRef = useRef(null)
  const mapRef = useRef(null)
  const [searchParams, setSearchParams] = useSearchParams()

  useEffect(() => {
    const v = searchParams.get('entregador')
    if (v) {
      const id = Number(v)
      setSelecionadoId(id)
      setPopupTarget(id)
      setMarcados((atual) => (atual.includes(id) ? atual : [...atual, id]))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams.toString()])

  // Escuta seleção de entregador no menu lateral
  useEffect(() => {
    const handler = (e) => {
      const id = Number(e.detail)
      if (id) {
        setSelecionadoId(id)
        setPopupTarget(id)
        setMarcados((atual) => (atual.includes(id) ? atual : [...atual, id]))
      }
    }
    window.addEventListener('entregador:selecionado', handler)
    return () => window.removeEventListener('entregador:selecionado', handler)
  }, [])

  const load = async () => {
    try {
      const { data } = await api.get('/entregas/localizacoes')
      setDados(data.dados)
      setAtualizado(new Date())
    } catch (e) {
      console.error(e)
    } finally {
      setLoading(false)
    }
  }

  // Carrega as vendas geolocalizadas apenas uma vez (não no loop de 15s
  // para não sobrecarregar o serviço de geocodificação)
  const loadVendas = async () => {
    try {
      const { data } = await api.get('/vendas/pedidos/geo', { timeout: 90000 })
      const comCoord = (data.dados || []).filter((v) => v.lat != null && v.lng != null)
      setVendas(comCoord)
    } catch (e) {
      console.error('Erro ao carregar vendas no mapa:', e)
    }
  }

  // Carrega as rotas (entregador -> suas entregas atribuídas)
  const loadRotas = async () => {
    try {
      const { data } = await api.get('/entregas/rotas', { timeout: 120000 })
      setRotas(data.dados || [])
      setRotasVersao((v) => (v || 0) + 1)
    } catch (e) {
      console.error('Erro ao carregar rotas:', e)
    }
  }

  const loadCadastrados = async () => {
    try {
      const { data } = await api.get('/entregas/entregadores')
      setCadastrados(data.dados || [])
    } catch (e) {
      console.error('Erro ao carregar entregadores:', e)
    }
  }

  const abrirAtribuicao = (dest, entregador) => {
    setAtribuicao({
      entrega_id: dest.entrega_id,
      cliente: dest.cliente,
      endereco: dest.endereco,
      cidade: dest.cidade,
      uf: dest.uf,
      produto: dest.produto,
      valor: dest.valor,
      status: dest.status,
      entregador_id: entregador?.id ?? dest.entregador_id ?? null,
      entregador_nome: entregador?.nome || dest.entregador_nome || '',
    })
    setAtribEntregadorId(entregador?.id != null ? String(entregador.id) : (dest.entregador_id != null ? String(dest.entregador_id) : ''))
    setAtribAviso(null)
    try { mapRef.current && mapRef.current.closePopup() } catch { /* ignora */ }
  }

  const carregarTodasAlternativas = async () => {
    // Entregas elegíveis: têm entregador com GPS (origem) e coordenadas no mapa.
    const ids = []
    rotas.forEach((rota) => {
      if (!rota.localizacao || rota.localizacao.lat == null || rota.localizacao.lng == null) return
      ;(rota.destinos || []).forEach((d) => {
        if (d.entrega_id != null && d.lat != null && d.lng != null) ids.push(d.entrega_id)
      })
    })
    const unicos = [...new Set(ids)]
    const novo = {}
    await Promise.all(unicos.map(async (id) => {
      try {
        const { data } = await api.get(`/entregas/${id}/rotas-alternativas`, { timeout: 60000 })
        if (data.dados && !data.dados.erro && data.dados.alternativas) novo[id] = data.dados
      } catch (e) {
        console.error('Erro ao carregar alternativas da entrega', id, e)
      }
    }))
    setAlternativasMap(novo)
  }

  useEffect(() => {
    if (mostrarAlternativas) {
      carregarTodasAlternativas()
    } else {
      setAlternativasMap({})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mostrarAlternativas, rotasVersao])

  // Otimiza a ordem de visita das entregas ativas do entregador, a partir de
  // um snapshot de rotas (para poder reotimizar logo após recarregar as rotas).
  const otimizarRotaDados = async (id, rotasAtuais) => {
    const alvo = Number(id)
    if (!alvo) return null
    setOtimId(alvo)
    const rota = rotasAtuais.find((r) => Number(r.entregador && r.entregador.id) === alvo)
    const destinos = (rota?.destinos || [])
      .filter((d) => d.entrega_id != null && d.lat != null && d.lng != null && !['entregue', 'cancelada'].includes(d.status))
    if (!destinos.length) {
      setOtimizada({ erro: 'Sem entregas com endereço no mapa para este entregador.' })
      return null
    }
    const loc = rota?.localizacao
    const origem = loc && loc.lat != null && loc.lng != null
      ? { lat: Number(loc.lat), lng: Number(loc.lng) }
      : (loja && loja.lat != null && loja.lng != null
        ? { lat: Number(loja.lat), lng: Number(loja.lng) }
        : null)
    setOtimizando(true)
    try {
      const { data } = await api.post(
        '/entregas/rota-otimizada',
        {
          entregador_id: alvo,
          entrega_ids: destinos.map((d) => d.entrega_id),
          origem,
          paradas: destinos.map((d) => ({
            entrega_id: d.entrega_id,
            cliente: d.cliente || '',
            endereco: d.endereco || '',
            lat: Number(d.lat),
            lng: Number(d.lng),
          })),
        },
        { timeout: 120000 },
      )
      setOtimizada(data.dados)
      return data.dados
    } catch (e) {
      console.error('Erro ao otimizar rota:', e)
      const detail = e.response?.data?.detail
      const msg = Array.isArray(detail)
        ? detail.map((d) => d?.msg || '').filter(Boolean).join('; ')
        : (detail || e.message || 'Falha ao otimizar a rota.')
      setOtimizada({ erro: msg })
      return null
    } finally {
      setOtimizando(false)
    }
  }

  const otimizarRota = (id) => otimizarRotaDados(id, rotas)

  const gravarAtribuicao = async (entregadorId, fechar) => {
    if (!atribuicao?.entrega_id) return
    setAtribSalvando(true)
    setAtribAviso(null)
    const antigoId = atribuicao.entregador_id != null ? Number(atribuicao.entregador_id) : null
    const otimAtivo = otimizada && !otimizada.erro ? Number(otimId) : null
    try {
      const { data } = await api.put(`/entregas/${atribuicao.entrega_id}/entregador`, {
        entregador_id: entregadorId || null,
      })
      const novo = data.dados || {}
      const novoId = novo.entregador_id != null ? Number(novo.entregador_id) : null
      setAtribuicao((atual) => atual ? {
        ...atual,
        entregador_id: novo.entregador_id ?? null,
        entregador_nome: novo.entregador_nome || '',
      } : atual)
      setAtribEntregadorId(novo.entregador_id != null ? String(novo.entregador_id) : '')
      if (novoId) {
        setMarcados((atual) => (atual.includes(novoId) ? atual : [...atual, novoId]))
      }
      setAtribAviso({ tipo: 'sucesso', msg: entregadorId ? 'Entregador atualizado.' : 'Atribuição removida.' })

      // Recarrega as rotas com os dados já gravados.
      let rotasFrescas = rotas
      try {
        const { data: rd } = await api.get('/entregas/rotas', { timeout: 120000 })
        rotasFrescas = rd.dados || []
        setRotas(rotasFrescas)
        setRotasVersao((v) => (v || 0) + 1)
      } catch (e) {
        console.error('Erro ao recarregar rotas:', e)
      }

      // Reotimiza automaticamente o entregador cuja rota estava em exibição,
      // se a mudança o afetou (era o entregador antigo ou o novo).
      if (otimAtivo && (otimAtivo === antigoId || otimAtivo === novoId)) {
        await otimizarRotaDados(otimAtivo, rotasFrescas)
      }

      if (fechar) setAtribuicao(null)
    } catch (e) {
      setAtribAviso({ tipo: 'erro', msg: e.response?.data?.detail || e.message || 'Erro ao salvar' })
    } finally {
      setAtribSalvando(false)
    }
  }

  const alternarEntregador = (id) => {
    const n = Number(id)
    setMarcados((atual) => {
      if (atual.includes(n)) {
        if (Number(otimId) === n) setOtimizada(null)
        return atual.filter((x) => x !== n)
      }
      return [...atual, n]
    })
  }

  useEffect(() => {
    load()
    loadVendas()
    loadRotas()
    loadCadastrados()
    api.get('/vendas/loja').then(({ data }) => {
      if (data.dados && data.dados.lat != null && data.dados.lng != null) setLoja(data.dados)
    }).catch(() => {})
  }, [])

  useEffect(() => {
    if (autoRefresh) {
      intervalRef.current = setInterval(load, 15000)
      return () => clearInterval(intervalRef.current)
    }
  }, [autoRefresh])

  // Abre popup do entregador selecionado no menu (uma vez por selecao)
  const lastPopupId = useRef(null)
  const dadosRef = useRef(dados)
  dadosRef.current = dados
  useEffect(() => {
    if (!selecionadoId) { lastPopupId.current = null; return }
    if (lastPopupId.current === selecionadoId) return
    const d = dadosRef.current.find((dd) => dd && dd.entregador && dd.entregador.id === selecionadoId && dd.localizacao)
    if (!d || !d.localizacao) return
    lastPopupId.current = selecionadoId
    const pos = [parseFloat(d.localizacao.lat), parseFloat(d.localizacao.lng)]
    const nome = d.entregador.nome || 'Entregador'
    const tel = d.entregador.telefone || '—'
    const loc = d.localizacao
    const status = loc ? (statusOnline(d) ? '● Online' : '● Offline') : ''
    const ultima = loc ? formatDate(loc.criado_em) : ''
    const vel = loc && loc.velocidade != null ? `${Number(loc.velocidade).toFixed(1)} km/h` : '—'
    const html = `<div style="min-width:180px"><strong>${nome}</strong>${status ? `<div style="font-size:12px;margin:2px 0;color:${status.includes('Online') ? '#34d399' : '#f87171'}">${status}</div>` : ''}<div style="font-size:12px">Telefone: ${tel}</div>${ultima ? `<div style="font-size:12px">Ultima posicao: ${ultima}</div>` : ''}<div style="font-size:12px">Velocidade: ${vel}</div></div>`
    const timer = setTimeout(() => {
      try {
        if (mapRef.current) {
          const popup = L.popup({ autoClose: true, closeOnClick: true })
          popup.setContent(html)
          mapRef.current.openPopup(popup, pos)
        }
      } catch (e) { console.error(e) }
    }, 500)
    return () => clearTimeout(timer)
  }, [selecionadoId])

  const comLocalizacao = dados.filter((d) => d.localizacao)

  // Centro do mapa: definido uma vez (na primeira carga), não muda depois
  // Centro fixo: definido uma vez na primeira carga, nunca muda
  const centroRef = useRef(null)
  if (!centroRef.current) {
    centroRef.current = [-23.5505, -46.6333]
  }
  // Atualiza apenas na primeira carga (quando ainda é o default)
  if (centroRef.current[0] === -23.5505 && centroRef.current[1] === -46.6333) {
    if (loja && loja.lat != null && loja.lng != null) {
      centroRef.current = [parseFloat(loja.lat), parseFloat(loja.lng)]
    } else if (comLocalizacao.length > 0) {
      const loc = comLocalizacao[0].localizacao
      centroRef.current = [parseFloat(loc.lat), parseFloat(loc.lng)]
    } else if (vendas.length > 0) {
      centroRef.current = [parseFloat(vendas[0].lat), parseFloat(vendas[0].lng)]
    }
  }
  const centro = centroRef.current

  const statusOnline = (d) => {
    if (!d.localizacao) return false
    try {
      const criado = new Date(d.localizacao.criado_em)
      return (Date.now() - criado.getTime()) < 5 * 60 * 1000
    } catch {
      return false
    }
  }

  const porId = new Map()
  const fonteLista = cadastrados.length ? cadastrados : rotas.map((r) => r.entregador).filter(Boolean)
  fonteLista.forEach((e) => {
    if (e && e.id != null && !porId.has(e.id)) porId.set(e.id, e)
  })
  const listaEntregadores = [...porId.values()].sort((a, b) =>
    String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR'))
  const idsMarcados = new Set(marcados.map(Number))
  const entregasVisiveis = rotas
    .reduce((n, r) => n + (r.destinos || []).filter((d) => d.lat != null && d.lng != null).length, 0)
  const pontosSelecao = []
  rotas.forEach((r) => {
    const focado = idsMarcados.size > 0 && idsMarcados.has(Number(r.entregador && r.entregador.id))
    if (idsMarcados.size > 0 && !focado) return
    const loc = r.localizacao
    if (loc && loc.lat != null && loc.lng != null) pontosSelecao.push([loc.lat, loc.lng])
    ;(r.destinos || []).forEach((d) => {
      if (d.lat != null && d.lng != null) pontosSelecao.push([d.lat, d.lng])
    })
  })
  const chaveSelecao = (idsMarcados.size ? marcados.slice().sort((a, b) => a - b).join(',') : 'todas') + ':' + pontosSelecao.length

  // Posição do entregador selecionado (para centralizar o mapa)
  const selecionado = dados.find((d) => d.entregador.id === selecionadoId && d.localizacao)
  const alvo = selecionado
    ? [parseFloat(selecionado.localizacao.lat), parseFloat(selecionado.localizacao.lng)]
    : null

  if (loading) return <Loader />

  return (
    <>
      <Topbar title="Rastreamento em Tempo Real" subtitle="Entregadores e localização das vendas via OpenStreetMap" />

      <div className="content animate-in" style={{ paddingTop: 16 }}>
        <div className="card barra-entregadores" style={{ marginBottom: 16, padding: '12px 16px' }}>
          <div className="text-sm text-muted" style={{ marginBottom: 8, fontWeight: 700 }}>Entregadores</div>
          {listaEntregadores.length === 0 ? (
            <span className="text-sm text-muted">Nenhum entregador cadastrado</span>
          ) : (
            <div className="row wrap" style={{ gap: 10 }}>
              {listaEntregadores.map((e) => {
                const id = Number(e.id)
                const on = idsMarcados.has(id)
                const loc = dados.find((d) => d.entregador && d.entregador.id === id)
                const qtd = (rotas.find((r) => r.entregador.id === id)?.destinos || []).length
                const inativo = e.ativo === 0 || e.ativo === false || e.ativo === '0'
                const otimizandoEste = otimizando && Number(otimId) === id
                return (
                  <div key={id} className="row" style={{ gap: 8, padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border, #ccc)', background: on ? 'rgba(29,78,216,0.12)' : 'transparent' }}>
                    <label className="row" style={{ gap: 8, cursor: 'pointer', margin: 0 }}>
                      <input
                        type="checkbox"
                        checked={on}
                        onChange={() => alternarEntregador(id)}
                        style={{ accentColor: 'var(--accent, #1d4ed8)' }}
                      />
                      <span className="fw-700">{e.nome || 'Entregador'}</span>
                      {inativo && <span className="text-muted text-sm">inativo</span>}
                      {loc && loc.localizacao && (
                        <span className="text-sm" style={{ color: statusOnline(loc) ? 'var(--success)' : 'var(--text-muted)' }}>
                          {statusOnline(loc) ? '●' : '○'}
                        </span>
                      )}
                      <span className="text-muted text-sm">{qtd}</span>
                    </label>
                    {on && (
                      <button
                        type="button"
                        onClick={() => otimizarRota(id)}
                        disabled={otimizandoEste}
                        title="Calcula a ordem mais curta de visita"
                        style={{ padding: '4px 10px', borderRadius: 8, border: 'none', background: otimizandoEste ? '#999' : '#1d4ed8', color: '#fff', fontWeight: 700, cursor: otimizandoEste ? 'default' : 'pointer' }}
                      >
                        {otimizandoEste ? 'Otimizando…' : 'Otimizar rota'}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}

          <div className="row space-between wrap" style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
            <div className="row wrap" style={{ gap: 16 }}>
              <div className="row">
                <Radio size={18} color="var(--success)" />
                <span className="fw-700">{comLocalizacao.length} entregadores localizados</span>
              </div>
              <div className="row">
                <Store size={18} color="var(--accent)" />
                <span className="fw-700">{entregasVisiveis} entregas no mapa</span>
              </div>
              <div className="row">
                <Route size={18} color="var(--primary)" />
                <span className="fw-700">
                  {rotas.reduce((n, r) => n + (r.localizacao ? r.destinos.filter((d) => d.lat != null && d.lng != null).length : 0), 0)} rotas
                </span>
              </div>
              <span className="text-muted text-sm">
                {atualizado ? <>Atualizado às {atualizado.toLocaleTimeString('pt-BR')}</> : ''}
              </span>
            </div>
            <div className="row wrap" style={{ gap: 16, alignItems: 'center' }}>
              <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={mostrarRotas}
                  onChange={(e) => setMostrarRotas(e.target.checked)}
                  style={{ accentColor: 'var(--accent)' }}
                />
                <span className="text-sm" style={{ fontWeight: 600 }}>Mostrar rotas</span>
              </label>

              {mostrarRotas && (
                <>
                  <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={corPorEntregador}
                      onChange={(e) => setCorPorEntregador(e.target.checked)}
                      style={{ accentColor: 'var(--accent)' }}
                    />
                    <span className="text-sm">Cor por entregador</span>
                  </label>

                  {!corPorEntregador && (
                    <label className="row" style={{ gap: 6, alignItems: 'center' }}>
                      <span className="text-sm">Cor:</span>
                      <div className="row" style={{ gap: 5 }}>
                        {['#6366f1', '#8b5cf6', '#22d3ee', '#34d399', '#fbbf24', '#f87171', '#ec4899'].map((c) => (
                          <button
                            key={c}
                            onClick={() => setCorRota(c)}
                            title={c}
                            style={{
                              width: 20, height: 20, borderRadius: '50%', border: '2px solid ' + (corRota === c ? '#fff' : 'transparent'),
                              background: c, cursor: 'pointer', padding: 0,
                            }}
                          />
                        ))}
                      </div>
                    </label>
                  )}

                  <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={dashedRota}
                      onChange={(e) => setDashedRota(e.target.checked)}
                      style={{ accentColor: 'var(--accent)' }}
                    />
                    <span className="text-sm">Tracejada</span>
                  </label>
                </>
              )}

              <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={autoRefresh}
                  onChange={(e) => setAutoRefresh(e.target.checked)}
                  style={{ accentColor: 'var(--accent)' }}
                />
                <span className="text-sm">Auto (15s)</span>
              </label>

              <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={mostrarAlternativas}
                  onChange={(e) => setMostrarAlternativas(e.target.checked)}
                  style={{ accentColor: 'var(--accent)' }}
                />
                <span className="text-sm" style={{ fontWeight: 600 }}>Mostrar rotas alternativas</span>
              </label>
            </div>
          </div>

          {otimizada && !otimizada.erro && (
            <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
              <div className="row space-between wrap" style={{ gap: 10, alignItems: 'center' }}>
                <strong>Rota otimizada — {otimizada.distancia_km} km{otimizada.km_roteada === false ? ' (linha reta)' : ''}</strong>
                <button
                  onClick={() => setOtimizada(null)}
                  style={{ padding: '4px 10px', borderRadius: 8, border: '1px solid var(--border, #ccc)', background: 'rgba(255,255,255,0.1)', color: '#fff', cursor: 'pointer' }}
                >
                  Limpar
                </button>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginTop: 8 }}>
                {(otimizada.ordem || []).map((p, i) => (
                  <div key={p.entrega_id} style={{ padding: '8px 12px', background: 'rgba(255,255,255,0.04)', borderRadius: 8, fontSize: 13 }}>
                    <strong>{p.n}. {p.cliente}</strong>{p.endereco ? ` — ${p.endereco}` : ''} <span className="text-muted">(+{p.km_etapa} km {i === 0 ? 'do ponto inicial' : 'da anterior'})</span>
                  </div>
                ))}
              </div>
              {(otimizada.nao_geolocalizadas || []).length > 0 && (
                <div className="text-sm" style={{ color: 'var(--warning)', marginTop: 6 }}>
                  Sem localização (fora da rota): entregas {otimizada.nao_geolocalizadas.join(', ')}
                </div>
              )}
            </div>
          )}
        </div>
        {otimizada && otimizada.erro && (
          <div className="card" style={{ marginBottom: 16, padding: 12, color: 'var(--danger)' }}>
            {otimizada.erro} <button onClick={() => setOtimizada(null)} style={{ marginLeft: 8, cursor: 'pointer' }}>OK</button>
          </div>
        )}

        <div className="card map-card">
          <MapContainer
            key={`map-r-${rotasVersao}`}
            center={centro}
            zoom={14}
            scrollWheelZoom
            style={{ height: 'calc(100vh - 220px)', minHeight: 520, width: '100%' }}
          >
            <MapCapture mapRef={mapRef} />
            <FitSelecao pontos={pontosSelecao} chave={chaveSelecao} />
            <TileLayer
              url="https://tile.openstreetmap.org/{z}/{x}/{y}.png"
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
            />
            {/* Marker da loja */}
            {loja && loja.lat != null && loja.lng != null && (
              <Marker position={[parseFloat(loja.lat), parseFloat(loja.lng)]} icon={lojaIcon()}>
                <Popup>
                  <div style={{ fontSize: 12 }}>
                    <strong>Loja</strong>
                    {loja.endereco ? <div>{loja.endereco}</div> : null}
                    {loja.cidade ? <div>{loja.cidade}{loja.uf ? `/${loja.uf}` : ''}</div> : null}
                  </div>
                </Popup>
              </Marker>
            )}

            {/* Entregas só entram no mapa quando o entregador está marcado.
                Os pins de venda soltos foram retirados para não mostrar a rota de todo mundo. */}

            {comLocalizacao.map((d, i) => {
              const loc = d.localizacao
              const lat = parseFloat(loc.lat)
              const lng = parseFloat(loc.lng)
              const online = statusOnline(d)
              const cores = ['#6366f1', '#8b5cf6', '#22d3ee', '#34d399', '#fbbf24', '#f87171']
              const cor = cores[i % cores.length]

              const isMarcado = idsMarcados.has(d.entregador.id)
              return (
                <div key={d.entregador.id}>
                  <CircleMarker
                    center={[lat, lng]}
                    radius={isMarcado ? 22 : 18}
                    pathOptions={{ color: cor, fillColor: cor, fillOpacity: isMarcado ? 0.28 : 0.15, weight: isMarcado ? 3 : 2 }}
                  />
                  <AutoOpenMarker
                    key={`ent-${d.entregador.id}`}
                    position={[lat, lng]}
                    icon={customIcon(cor)}
                    aberto={popupTarget === d.entregador.id}
                    onOpen={() => setPopupTarget(null)}
                  >
                    <Tooltip permanent direction="top" offset={[0, -18]}>
                      {d.entregador.nome} {statusOnline(d) ? '●' : '○'}
                    </Tooltip>
                    <Popup>
                      <div style={{ minWidth: 180 }}>
                        <strong>{d.entregador.nome}</strong>
                        <div className="text-sm" style={{ color: online ? 'var(--success)' : 'var(--danger)' }}>
                          {online ? '● Online' : '● Offline'}
                        </div>
                        <div className="text-sm">Telefone: {d.entregador.telefone || '—'}</div>
                        <div className="text-sm">Última posição: {formatDate(loc.criado_em)}</div>
                        <div className="text-sm">Velocidade: {loc.velocidade != null ? `${Number(loc.velocidade).toFixed(1)} km/h` : '—'}</div>
                      </div>
                    </Popup>
                  </AutoOpenMarker>
                </div>
              )
            })}

            {/* Todas as entregas ativas, com ou sem checkbox marcado.
                A linha só liga se o entregador tiver posição. */}
            {rotas.map((rota) => {
                const ent = rota.entregador || {}
                const loc = rota.localizacao
                const origem = loc && loc.lat != null && loc.lng != null
                  ? [parseFloat(loc.lat), parseFloat(loc.lng)]
                  : null
                const otimDeste = otimizada && !otimizada.erro && Number(otimId) === ent.id
                const cores = ['#6366f1', '#8b5cf6', '#22d3ee', '#34d399', '#fbbf24', '#f87171']
                const indice = listaEntregadores.findIndex((e) => e.id === ent.id)
                const corEnt = cores[(indice >= 0 ? indice : 0) % cores.length]
                const rotaCor = corPorEntregador ? corEnt : corRota
                return (rota.destinos || [])
                  .filter((dest) => dest.lat != null && dest.lng != null)
                  .map((dest) => {
                    const dlat = parseFloat(dest.lat)
                    const dlng = parseFloat(dest.lng)
                    const positions = origem
                      ? (dest.rota && dest.rota.length > 1
                        ? dest.rota.map((p) => [parseFloat(p[0]), parseFloat(p[1])])
                        : [origem, [dlat, dlng]])
                      : null
                    const rotulo = fmtRota(dest.distancia_km, dest.duracao_min)
                    const meio = pontoMedio(positions)
                    return (
                      <div key={`rota-${ent.id}-${dest.entrega_id ?? dest.pedido_id}-v${rotasVersao}`}>
                        {mostrarRotas && !otimDeste && positions && (
                          <>
                            <PolylineRota
                              positions={positions}
                              cor={rotaCor}
                              corBorda={ROTA_BORDA}
                              peso={7}
                              pesoBorda={13}
                              dash={dashedRota ? '12 10' : undefined}
                              opacity={0.95}
                            />
                            {rotulo && meio && (
                              <Marker position={meio} icon={rotuloIcon(rotulo)} interactive={false} />
                            )}
                          </>
                        )}
                        {!otimDeste && (
                          <Marker position={[dlat, dlng]} icon={destinoIcon()}>
                            <Popup minWidth={220}>
                              <ConteudoPopupEntrega
                                dest={dest}
                                entregadorNome={ent.nome}
                                onAtribuir={() => abrirAtribuicao(dest, ent)}
                                onAlternativas={mostrarAlternativas ? () => carregarAlternativas(dest.entrega_id) : undefined}
                              />
                            </Popup>
                          </Marker>
                        )}
                      </div>
                    )
                  })
              })}

            {/* Rota otimizada: trajeto único na ordem calculada */}
            {otimizada && !otimizada.erro && (otimizada.geometria || []).length > 1 && (() => {
              const geo = otimizada.geometria.map((p) => [parseFloat(p[0]), parseFloat(p[1])])
              const meio = pontoMedio(geo)
              const rotulo = fmtRota(otimizada.distancia_km, otimizada.duracao_min)
              return (
                <Fragment key={`otim-${(otimizada.ordem || []).map((p) => p.entrega_id).join('-')}`}>
                  <PolylineRota
                    positions={geo}
                    cor={ROTA_COR}
                    corBorda={ROTA_BORDA}
                    peso={9}
                    pesoBorda={16}
                    opacity={0.95}
                  />
                  {rotulo && meio && (
                    <Marker position={meio} icon={rotuloIcon(rotulo)} interactive={false} />
                  )}
                </Fragment>
              )
            })()}
            {(otimizada && !otimizada.erro ? otimizada.ordem || [] : []).map((p) => (
              p.lat != null && p.lng != null ? (
                <Marker key={`otim-${p.entrega_id}`} position={[parseFloat(p.lat), parseFloat(p.lng)]} icon={numeroIcon(p.n)}>
                  <Popup minWidth={220}>
                    <ConteudoPopupEntrega
                      dest={{ ...p, cliente: `${p.n}) ${p.cliente || 'Entrega'}` }}
                      entregadorNome={(rotas.find((r) => r.entregador.id === Number(otimId)) || {}).entregador?.nome}
                      onAtribuir={() => abrirAtribuicao(
                        p,
                        (rotas.find((r) => r.entregador.id === Number(otimId)) || {}).entregador,
                      )}
                    />
                  </Popup>
                </Marker>
              ) : null
            ))}

            {/* Rotas alternativas (caminhos possiveis) das entregas com origem */}
            {mostrarAlternativas && Object.values(alternativasMap).map((dados, gi) =>
              (dados.alternativas || []).map((alt, i) => {
                const pts = (alt.pontos || []).map((p) => [parseFloat(p[0]), parseFloat(p[1])])
                if (pts.length < 2) return null
                const meio = pontoMedio(pts)
                const rotulo = (dados.alternativas.length > 1 ? `Alternativa ${i + 1} · ` : '') + fmtRota(alt.km, alt.min)
                return (
                  <div key={`alt-${gi}-${i}`}>
                    <PolylineRota
                      positions={pts}
                      cor={ALT_COR}
                      corBorda={ALT_BORDA}
                      peso={6}
                      pesoBorda={11}
                      dash="10 8"
                      opacity={0.9}
                    />
                    {meio && rotulo && <Marker position={meio} icon={rotuloIcon(rotulo)} interactive={false} />}
                  </div>
                )
              })
            )}
          </MapContainer>
        </div>
      </div>

      {atribuicao && (
        <div className="modal-overlay" onMouseDown={(e) => e.stopPropagation()}>
          <div className="modal" style={{ width: 400 }} onMouseDown={(e) => e.stopPropagation()}>
            <button className="modal-close" type="button" onClick={() => setAtribuicao(null)} title="Fechar">✕</button>
            <h3 style={{ marginTop: 0 }}>Atribuir entregador</h3>
            <p className="fw-700" style={{ marginBottom: 4 }}>{atribuicao.cliente || 'Entrega'}</p>
            <p className="text-sm text-muted" style={{ marginTop: 0 }}>
              {[atribuicao.endereco, [atribuicao.cidade, atribuicao.uf].filter(Boolean).join('/')].filter(Boolean).join(' — ') || 'Sem endereço'}
            </p>
            <p className="text-sm">Entregador atual: <strong>{atribuicao.entregador_nome || 'Nenhum'}</strong></p>
            <label className="text-sm" htmlFor="atribEntregador">Trocar entregador</label>
            <select
              id="atribEntregador"
              className="input"
              value={atribEntregadorId}
              onChange={(e) => setAtribEntregadorId(e.target.value)}
              style={{ margin: '6px 0 12px' }}
            >
              <option value="">Selecione o entregador...</option>
              {listaEntregadores.map((e) => (
                <option key={e.id} value={e.id}>{e.nome}</option>
              ))}
            </select>
            {atribAviso && (
              <p className="text-sm" style={{ color: atribAviso.tipo === 'sucesso' ? 'var(--success)' : 'var(--danger)' }}>
                {atribAviso.msg}
              </p>
            )}
            <div className="row wrap" style={{ justifyContent: 'space-between', gap: 8 }}>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={atribSalvando || !atribuicao.entregador_id}
                onClick={() => {
                  if (!window.confirm('Remover o entregador desta entrega?')) return
                  gravarAtribuicao(null, false)
                }}
              >
                Remover atribuição
              </button>
              <div className="row" style={{ gap: 8 }}>
                <button type="button" className="btn btn-primary" disabled={atribSalvando || !atribEntregadorId} onClick={() => gravarAtribuicao(Number(atribEntregadorId), false)}>
                  Aplicar
                </button>
                <button type="button" className="btn btn-primary" disabled={atribSalvando || !atribEntregadorId} onClick={() => gravarAtribuicao(Number(atribEntregadorId), true)}>
                  Salvar e Fechar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  )
}