import ExpoModulesCore
import UIKit

/// UserDefaults, unlike the keychain, is erased with the app: a new install looks again.
private let copiedLinkCheckedKey = "betterrewards.copied_link_checked"

public final class BetterRewardsExpoModule: Module {
  public func definition() -> ModuleDefinition {
    Name("BetterRewardsExpo")

    Constants([
      "platform": "ios"
    ])

    // iOS does not expose a store install referrer API; Universal Links and referral / offer codes
    // are handled through Expo Linking and the JS client.
    AsyncFunction("getInstallReferrerAsync") { () -> [String: Any]? in
      return nil
    }

    // The text on the pasteboard when it is a web address, the first time this is called after an
    // install; nil afterwards. Asking whether there is an address shows nothing to the user. Only
    // reading it does: iOS asks for permission, and answers nil when the user says no. The read
    // waits for that answer, so it stays off the main queue (the default for AsyncFunction).
    AsyncFunction("takeCopiedLinkAsync") { () -> String? in
      let defaults = UserDefaults.standard
      if defaults.bool(forKey: copiedLinkCheckedKey) { return nil }
      defaults.set(true, forKey: copiedLinkCheckedKey)
      let pasteboard = UIPasteboard.general
      return pasteboard.hasURLs ? pasteboard.string : nil
    }
  }
}
