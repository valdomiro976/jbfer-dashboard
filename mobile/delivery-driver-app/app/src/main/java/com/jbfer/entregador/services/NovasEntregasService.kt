package com.jbfer.entregador.services

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.jbfer.entregador.R
import com.jbfer.entregador.data.api.ApiClient
import com.jbfer.entregador.data.api.SessionManager
import com.jbfer.entregador.ui.home.HomeActivity
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class NovasEntregasService : Service() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val channelId = "novas_entregas"
    private val notificationId = 200

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!SessionManager.isLoggedIn()) {
            stopSelf()
            return START_NOT_STICKY
        }
        startForeground(notificationId, buildForegroundNotification())
        startPolling()
        return START_STICKY
    }

    private fun startPolling() {
        scope.launch {
            while (true) {
                try {
                    val response = ApiClient.api.minhasTarefas()
                    val tarefas = response.tarefas.orEmpty()
                    val ids = tarefas.map { it.id }.toSet()
                    val saved = getSavedIds()
                    val novas = tarefas.filter { it.id !in saved }
                    if (novas.isNotEmpty()) {
                        // Salva IDs das novas entregas para exibir "NOVA" no status
                        val prefsNovas = getSharedPreferences("novas_entregas_ids", Context.MODE_PRIVATE)
                        val existing = prefsNovas.getStringSet("ids", emptySet()) ?: emptySet()
                        prefsNovas.edit().putStringSet("ids", existing + novas.map { it.id.toString() }).apply()
                        emitirNotificacao(novas)
                        saveIds(ids)
                        // Envia broadcast para recarregar a tela de tarefas
                        sendBroadcast(Intent("com.jbfer.entregador.NOVA_ENTREGA"))
                        // Seta flag para navegar para tarefas
                        getSharedPreferences("nav_prefs", Context.MODE_PRIVATE).edit().putBoolean("navigate_tasks", true).apply()
                    } else if (saved != ids) {
                        saveIds(ids)
                    }
                } catch (e: Exception) {
                    // ignora erros de rede
                }
                delay(30000) // 30 segundos
            }
        }
    }

    private fun emitirNotificacao(novas: List<com.jbfer.entregador.data.model.Tarefa>) {
        val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val titulo = if (novas.size == 1) "Nova entrega atribuída!" else "${novas.size} novas entregas atribuídas!"
        val texto = novas.joinToString(", ") { it.clienteNome ?: "Cliente" }

        val intent = Intent(this, HomeActivity::class.java).apply {
            putExtra("navigate_to", "tasks")
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pendingIntent = PendingIntent.getActivity(
            this, 0, intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val notification = NotificationCompat.Builder(this, channelId)
            .setContentTitle(titulo)
            .setContentText(texto)
            .setSmallIcon(R.drawable.ic_tarefas)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent)
            .build()

        manager.notify(notificationId + 1, notification)
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                channelId,
                "Novas Entregas",
                NotificationManager.IMPORTANCE_HIGH
            ).apply {
                description = "Notificações de novas entregas atribuídas"
                enableVibration(true)
            }
            val manager = getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(channel)
        }
    }

    private fun buildForegroundNotification(): Notification {
        return NotificationCompat.Builder(this, channelId)
            .setContentTitle("Monitorando novas entregas")
            .setContentText("Verificando a cada 30 segundos")
            .setSmallIcon(R.drawable.ic_tarefas)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOngoing(true)
            .build()
    }

    private fun getSavedIds(): Set<Int> {
        val prefs = getSharedPreferences("novas_entregas_prefs", Context.MODE_PRIVATE)
        val str = prefs.getString("ids", "") ?: ""
        return str.split(",").mapNotNull { it.toIntOrNull() }.toSet()
    }

    private fun saveIds(ids: Set<Int>) {
        val prefs = getSharedPreferences("novas_entregas_prefs", Context.MODE_PRIVATE)
        prefs.edit().putString("ids", ids.joinToString(",")).apply()
    }

    override fun onDestroy() {
        super.onDestroy()
        scope.cancel()
    }

    companion object {
        fun start(context: Context) {
            val intent = Intent(context, NovasEntregasService::class.java)
            ContextCompat.startForegroundService(context, intent)
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, NovasEntregasService::class.java))
        }
    }
}