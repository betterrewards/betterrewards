package network.betterrewards.expo

import com.android.installreferrer.api.InstallReferrerClient
import com.android.installreferrer.api.InstallReferrerStateListener
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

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
      var settled = false

      fun finish(result: Map<String, Any?>?) {
        if (settled) return
        settled = true
        try {
          client.endConnection()
        } catch (_: Throwable) {
          // Ignore disconnect errors after resolving.
        }
        promise.resolve(result)
      }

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
