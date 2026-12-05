import type { RoutingProfile } from "@null/shared";

/** Profiles as offered in the composer and on the Models page: value, label, what it does. */
export const PROFILES: Array<[RoutingProfile, string, string]> = [
  ["automatic", "Automatic", "Follows your routing mode (Models page) and the kind of request."],
  ["fast", "Fast", "Small models, and the provider that answered fastest in your recent replies."],
  ["smart", "Smart", "The largest model each provider offers."],
  ["coding", "Coding", "Models made for code when a provider has one."],
  ["private", "Private", "Only models on this device or your network. Nothing goes to the cloud."],
  ["offline", "Offline", "Only models on this computer. Works without any network."],
];
