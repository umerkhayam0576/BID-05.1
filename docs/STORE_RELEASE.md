# Putting the Refay Management phone app in the App Store and Google Play

The app is one code base (`mobile-app/`) that builds for iPhone/iPad and Android. This is the order of work. Steps marked **YOU** need your accounts or decisions; everything else is already prepared in the repository.

## 1. Before anything else — **YOU**
| What | Why | Cost / time |
|---|---|---|
| Apple Developer Program account | Needed to build for iPhone and publish to the App Store | US$99 / year, approval 1–2 days |
| Google Play Console account | Needed to publish to Google Play | US$25 once, identity check a few days |
| Expo account (free) at expo.dev | Builds the apps in the cloud (EAS), so no Mac is needed | Free tier is enough to start |
| Your live server address (https) | Baked into the app at build time | Must be https |
| Server certificate fingerprints | Lets the app refuse fake servers (see `mobile-app/README.md`, "pinning") | One current + one backup |
| App artwork | Real icon (1024×1024), Android adaptive icon, splash | `mobile-app/assets/images/` currently holds placeholders |

## 2. One-time setup (≈30 minutes, with the accounts)
```
cd mobile-app
npm install -g eas-cli          # or use npx eas-cli
eas login
eas init                        # creates the EAS project id; put it in app.json -> expo.extra.eas.projectId
```
Then open `mobile-app/eas.json` and replace the three `REPLACE-WITH-…` values (test server, live server, App Store Connect app id). Add `play-service-account.json` (Google Play API key) next to it; it is git-ignored.

## 3. Builds
| Goal | Command | Result |
|---|---|---|
| Test build you can install on your own phone (Android) | `eas build --profile preview --platform android` | An `.apk` link |
| Test build on iPhone (needs your Apple account; devices registered) | `eas build --profile preview --platform ios` | Installable via link |
| Development build (needed to test push, Face ID, pinning) | `eas build --profile development --platform all` | Dev client |
| **Store builds** | `eas build --profile production --platform all` | `.aab` (Android) and `.ipa` (iPhone) |

Version numbers go up by themselves for store builds (`autoIncrement`). Change the visible version in `app.json` → `expo.version` for each public release.

## 4. Sending to the stores
```
eas submit --profile production --platform ios       # to TestFlight / App Store Connect
eas submit --profile production --platform android   # to the Play Console internal track
```
Start on **TestFlight** (iPhone) and the Play **internal testing** track (Android) with your own team for a week before public release.

## 5. What the stores ask for (drafts are in `docs/store/`)
- **Privacy policy** at a public web address — draft: `docs/store/PRIVACY_POLICY.md` (have a lawyer review it, then publish it on your website).
- **Store listing** text, screenshots (phone sizes), category, age rating — draft: `docs/store/STORE_LISTING.md`.
- **Data safety / App Privacy answers** — prepared in `docs/store/STORE_LISTING.md`.
- **Demo account** for the reviewers (they must be able to sign in): create a test company with sample data and give them its email and password in the review notes. Apple and Google both reject apps they cannot sign in to.
- **Export compliance**: already answered in `app.json` (`ITSAppUsesNonExemptEncryption: false` — the app only uses standard HTTPS).

## 6. Review times and common rejections
- Apple: usually 1–2 days. Common reasons: reviewers cannot sign in, missing privacy policy link, a button that does nothing, crash on launch.
- Google: usually 1–3 days for the first release; new personal accounts must run a closed test with 12+ testers for 14 days before production (organisation accounts are exempt).

## 7. After release
Server-side changes reach everyone at once. App changes need a new build and store review. Use `minAppVersion` (server setting) to require an update when a release fixes something important; the app then asks people to update.
