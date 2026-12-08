# AI Studio prompt: p2p website English-only UI and offline banner

Copy everything below the line into Google AI Studio (Build) for the repo `meertabi/P2pioswhats`.

---

Make these small frontend-only changes.

Do not change:
- the server API
- the E2EE format
- the upload protocol
- the database
- any feature (do not add voice notes; the app has voice calls only)

## 1) Remove the offline banner

Delete the amber banner that says: "You are offline. Cached encrypted chats remain available — queued messages will auto-send on reconnect."

- In `src/App.tsx`, remove `<OfflineIndicator />` (around line 382) and its import.
- Delete `src/components/OfflineIndicator.tsx` if nothing else uses it.

## 2) The whole UI must be in English (no Roman Urdu)

Replace these strings exactly:

| File | Line(s) | Old | New |
|---|---|---|---|
| `src/components/ChatWorkspace.tsx` | ~2426 and ~5494 | `Offline — messages send nahi honge` | `You're offline. Messages can't be sent right now.` |
| `src/context/CallContext.tsx` | ~554 | `Microphone se awaaz nahi ja rahi. App me Microphone permission check karein.` | `Your microphone isn't sending any audio. Please check the app's microphone permission.` |
| `src/context/CallContext.tsx` | ~975, 1043, 1088, 1410, 1744, 2078 | `Connection nahi ban saki. Mobile data par TURN relay zaroori hai.` | `Couldn't connect the call. A TURN relay is required on mobile data.` |
| `src/context/CallContext.tsx` | ~976, 1044, 1411, 1745, 2079 | `Network issue — dobara try karein` | `Network issue. Please try again.` |
| `src/context/CallContext.tsx` | ~1718 | `Ye call khatam ho chuki hai` | `This call has already ended.` |

Then search the whole `src/` folder for any other Roman Urdu or Hindi words in UI text and translate them to clear, professional English. This covers toasts, labels, placeholders, titles, aria-labels and error messages. Words to look for include nahi, karein, hai, honge, dobara, zaroori, khatam, chahiye, mein, aur.

Do NOT change the Miko companion chat replies. Miko mirrors the user's own language on purpose.

After the changes, run the TypeScript build and fix any type errors.
