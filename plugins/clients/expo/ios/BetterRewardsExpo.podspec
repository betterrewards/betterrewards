require 'json'

package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'BetterRewardsExpo'
  s.version        = package['version']
  s.summary        = 'BetterRewards referral attribution module for Expo (iOS & Android)'
  s.description    = 'Captures referral links and StoreKit 2 attribution tokens for a self-hosted betterrewards instance.'
  s.license        = package['license']
  s.author         = 'betterrewards'
  s.homepage       = 'https://betterrewards.network'
  s.platforms      = { :ios => '15.1' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://github.com/betterrewards/betterrewards.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{h,m,mm,swift}'
end
