# Quay for Android prototypes

Throwaway prototypes for the Quay for Android v1 wayfinder map. This branch is a
record only and is never merged. Each page is a standalone HTML fragment with
example data; nothing is wired to Quay.

- `quay-android-screens.html`: one phone-sized mock of the companion app. It
  covers pairing (first screen, no screen lock, scan, code, alert setup), the
  app lock, home, a waiting permission request, a `quay_ask` and a
  `quay_review`, an agent's screen with a stand-in terminal, starting a new
  session, the PC out of reach, the ways a pairing ends, the update screens,
  settings and notifications. Switches change the open choices: three home
  screens (one list, tabs, a deck), whether a waiting item opens as a screen or
  a sheet, Allow and Deny on the list, three new-session screens (one form,
  three steps, prompt first), two out-of-reach states and two first screens.
  It has a guided walkthrough and a decision form with one Copy button.
