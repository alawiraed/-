# Security Summary

**Reviewed Files**: 9
**Issues Resolved**: 5

### Issues Resolved
| Area | File | Line | What Was Happening | Impact | Status | How It Was Fixed |
|---|---|---|---|---|---|---|
| Unsanitized SVG Rendering | `app/src/main/assets/index.html` | 3479 | Remote `boardLetters` received from an online room were interpolated directly into an SVG string assigned to `innerHTML`. | High | Fixed | Added `sanitizeCellLetter` and `escapeHtml` when applying remote room state and rendering SVG cells, plus sanitization in both Android and web bridges. |
| WebView Origin & File Access | `app/src/main/java/com/example/MainActivity.kt` | 521 | WebView enabled `allowFileAccess` and `allowFileAccessFromFileURLs`, lacked URL navigation confinement while `AndroidBridge` was exposed, and left an unused file chooser active. | High | Fixed | Disabled arbitrary file and content access settings, added `shouldOverrideUrlLoading` restricting navigation strictly to `file:///android_asset/`, disabled `onShowFileChooser`, and sanitized export filenames. |
| Multiplayer Room Validation & Sender Checks | `firestore.rules` | 110 | Room updates skipped bounds/type checks on several gameplay fields (`selectedR`, `selectedC`, `redSkips`, `questionId`, `quickMsgId`), did not verify `quickMsgSender` against the caller's role, and room creation did not require `guestUid`/`guestName` to start empty. | Medium | Fixed | Enforced full field validation on room creation and updates, added caller-role verification for `quickMsgSender`, required empty guest fields on creation, and optimized rule evaluation under the 1,000-expression limit. |
| Predictable Room Code Generation | `app/src/main/java/com/example/data/FirebaseSupport.kt`, `app/src/main/assets/web-firebase.js` | 476 | 6-character waiting room codes were generated with standard `Random` / `Math.random()`, weakening unpredictability for waiting rooms readable by exact code. | Medium | Fixed | Switched room code generation to `java.security.SecureRandom` on Android and `window.crypto.getRandomValues` on web. |
| Account Deletion Re-Authentication Context | `app/src/main/java/com/example/data/FirebaseSupport.kt` | 946 | `deleteSignedInAccount` cast `context as? Activity` instead of unwrapping `ContextWrapper`, which could fail re-authentication prompts before deleting an account. | Low | Fixed | Switched to `context.findActivity()` to reliably unwrap the host `Activity` during recent-login verification. |

### Safeguards Verified
| Area | File | How It's Protected |
|---|---|---|
| Google Sign-In & App Signing | `app/src/main/java/com/example/data/FirebaseSupport.kt`, `app/google-services.json`, `debug.keystore` | Uses Credential Manager (`GetSignInWithGoogleOption` / `GetGoogleIdOption`) with `R.string.default_web_client_id`, `debug.keystore` SHA-1 (`ea01f69b657c0e1013554a0a81c13365c7789e12`) matches `google-services.json`, and no anonymous/email-password fallback or hardcoded OAuth client IDs exist. |
| User Profile & Match History Access | `firestore.rules`, `app/src/main/java/com/example/data/FirebaseSupport.kt` | Requires Firebase Auth UID ownership (`request.auth.uid == userId`), disables `/users` listing, makes match records immutable (`update: false`), and validates all field types, lengths, and server timestamps. |
| Account Cleanup & Sign-Out | `app/src/main/java/com/example/data/FirebaseSupport.kt`, `app/src/main/assets/web-firebase.js` | Sign-out clears Credential Manager state and Firebase Auth session; account deletion closes/leaves active rooms, deletes Firestore match history and profile documents, re-authenticates if needed, and deletes the Firebase Auth user. |
| Deep Link & Manifest Exposure | `app/src/main/AndroidManifest.xml`, `app/src/main/java/com/example/MainActivity.kt` | Declares only normal permissions (`INTERNET`, `VIBRATE`) and strictly extracts `[A-Za-z0-9]{6}` room codes from incoming invite URIs before passing them to the UI. |
| Secrets & Key Handling | `.env.example`, `app/src/main/assets/web-firebase.js` | No private server secrets or Gemini API keys are hardcoded; web Firebase config uses standard public client identifiers. |

## PoC Verification

### Unsanitized Remote Board Letter SVG Rendering

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unsanitized HTML/SVG Rendering |
| Impact | High |
| Affected File | `app/src/main/assets/index.html:3479` |
| Test Scenario | A malicious room participant writes `"<image href=x onerror=alert(1)>"` into `boardLetters[0]` in Firestore for a shared room. |

#### How It Was Fixed
Added client and bridge sanitization (`sanitizeCellLetter`) stripping angle brackets and quotes while bounding cells to 4 characters, and wrapped `cell.letter` in `escapeHtml()` before assigning SVG markup to `innerHTML`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Opponent update passes through `syncRoomUpdates` (`FirebaseSupport.kt:683`) or `syncOnlineRoomJson` (`web-firebase.js:801`) | `<`, `>`, `"`, `'`, `&` are stripped and value is truncated to 4 chars |
| 2 | Even if written directly via Firestore API, victim receives snapshot in `applyRemoteRoomState` (`index.html:5950`) | `sanitizeCellLetter` strips HTML characters and falls back cleanly |
| 3 | `renderBoard()` (`index.html:3479`) builds SVG markup with `escapeHtml(cell.letter)` | Any residual special characters are entity-encoded as plain SVG `<text>`, never parsed as executable elements |

#### Conclusion
**Fix Verified** - Malicious markup in remote board letters cannot break out of SVG text nodes or execute JavaScript in the WebView.

### WebView External Navigation With Privileged Bridge

#### Summary
| Field | Value |
|---|---|
| Issue Type | Unrestricted WebView Navigation & File Access |
| Impact | High |
| Affected File | `app/src/main/java/com/example/MainActivity.kt:716` |
| Test Scenario | An attempted WebView navigation to `https://evil.example/payload.html` or `file:///data/local/tmp/secret` while `AndroidBridge` is registered. |

#### How It Was Fixed
Disabled arbitrary `file://` and `content://` access in `WebSettings` and added `shouldOverrideUrlLoading` on `WebViewClient` to block any URL outside `file:///android_asset/`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Navigation request enters `WebViewClient.shouldOverrideUrlLoading` (`MainActivity.kt:716`) | URL is inspected against `"file:///android_asset/"` prefix |
| 2 | `https://evil.example/...` or `file:///data/...` does not start with `file:///android_asset/` | Returns `true`, cancelling the load inside the WebView |
| 3 | `WebSettings` (`MainActivity.kt:521-526`) enforces `allowFileAccess = false` and `allowFileAccessFromFileURLs = false` | Local asset bundle still loads while filesystem/cross-origin file reads remain blocked |

#### Conclusion
**Fix Verified** - Untrusted external origins and local filesystem URLs cannot load in the WebView or reach `AndroidBridge`.

### Spoofed Quick-Message Sender & Unbounded Room Fields

#### Summary
| Field | Value |
|---|---|
| Issue Type | Missing Role & Bounds Enforcement in Database Rules |
| Impact | Medium |
| Affected File | `firestore.rules:110` |
| Test Scenario | Guest (`bob_456`) sends a Firestore `update` setting `quickMsgSender: "red"` (impersonating Host) or setting `redSkips: 5` / `selectedR: 99` / oversized `questionId`. |

#### How It Was Fixed
Updated `isValidRoleRoomUpdate` in `firestore.rules` so `quickMsgSender` can only change to `''` or the caller's own slot (`'red'` for host, `'blue'` for guest), enforced `isValidRoomQuestionAndMsg` and `isValidRoomGame` on active room updates, and bounded `selectedR`/`selectedC` to `-1..8`.

#### Step-by-Step Trace
| Step | What Happens in the Code | Outcome |
|---|---|---|
| 1 | Guest `bob_456` sends `update` with `quickMsgSender: "red"` | Enters `canUpdateActiveRoom(roomId)` (`firestore.rules:193`) |
| 2 | `isValidRoleRoomUpdate(d, p)` (`firestore.rules:120`) evaluates `d.quickMsgSender == (request.auth.uid == p.hostUid ? 'red' : 'blue')` | Evaluates `'red' == 'blue'` → `false` |
| 3 | Out-of-bounds `redSkips: 5`, `selectedR: 99`, or 81-char `questionId` hit `isValidRoomGame` / `isValidRoomQuestionAndMsg` | Rejected with `PERMISSION_DENIED` |

#### Conclusion
**Fix Verified** - Emulator tests confirm spoofed message senders, out-of-range game fields, and oversized strings are rejected by Firestore rules.
