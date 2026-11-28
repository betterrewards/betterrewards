import ExpoModulesCore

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
  }
}
