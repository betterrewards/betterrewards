package network.betterrewards.expo

import android.os.Handler
import android.os.Looper
import com.android.installreferrer.api.InstallReferrerClient
import com.android.installreferrer.api.InstallReferrerStateListener
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.atomic.AtomicBoolean

/** Play services can leave the connection hanging (no callback at all); give up after this. */
private const val INSTALL_REFERRER_TIMEOUT_MS = 10_000L

class BetterRewardsExpoModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("BetterRewardsExpo")

    Constants("platform" to "android")

    AsyncFunction("getInstallReferrerAsync") { promise: Promise ->
      val context = appContext.reactContext
      if (context == null) {
        promise.resolve(null)
        return@AsyncFunction
      }

      val client = InstallReferrerClient.newBuilder(context).build()
      val settled = AtomicBoolean(false)
      val timeout = Handler(Looper.getMainLooper())

      fun finish(result: Map<String, Any?>?) {
        if (!settled.compareAndSet(false, true)) return
        timeout.removeCallbacksAndMessages(null)
        try {
          client.endConnection()
        } catch (_: Throwable) {
          // Ignore disconnect errors after resolving.
        }
        promise.resolve(result)
      }

      // Resolve null rather than never: the next launch reads the referrer again.
      timeout.postDelayed({ finish(null) }, INSTALL_REFERRER_TIMEOUT_MS)
      try {
        client.startConnection(object : InstallReferrerStateListener {
          override fun onInstallReferrerSetupFinished(responseCode: Int) {
            if (responseCode != InstallReferrerClient.InstallReferrerResponse.OK) {
              finish(null)
              return
            }
            try {
              val details = client.installReferrer
              finish(
                mapOf(
                  "installReferrer" to details.installReferrer,
                  "referrerClickTimestampSeconds" to details.referrerClickTimestampSeconds,
                  "installBeginTimestampSeconds" to details.installBeginTimestampSeconds,
                )
              )
            } catch (_: Throwable) {
              finish(null)
            }
          }

          override fun onInstallReferrerServiceDisconnected() {
            finish(null)
          }
        })
      } catch (_: Throwable) {
        finish(null)
      }
    }
  }
}
