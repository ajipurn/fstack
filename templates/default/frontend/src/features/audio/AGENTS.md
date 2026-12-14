# Audio: dashboard

The Audio page's notes. The dashboard's rules are in `../../../AGENTS.md`, and the API's in
`backend/app/features/audio/AGENTS.md`.

- `module.ts` adds the page at `/audio`, its tab right after the Playground, and what opens it
  (`audio.view`). Uploading, recording, speaking, transcribing and deleting need
  `audio.edit` (`useCan("audio.edit")`); without it the recordings are to play and read.
- Its keys and endpoints are its own (`hooks.ts`). A recording goes up as a raw body
  (`upload()` in `lib/api.ts`) to `/api/uploads/recordings`.
- The recordings are a list beside the open one (`.recordings` in `styles/layout.css`, a
  container query on the content area; stacked when narrower): `?recording=` opens one,
  else the page's first, and its row is lit (`styles/pui.css`). The list folds its columns
  into one, so it never scrolls sideways and pins none.
- Players are the kit's `AudioPlayer`, with `useCue` (`ui/sharedAudio.ts`) for the word
  playing in a transcript. Model picks are the kit's `ModelPicker` over the models a
  provider lists for transcription or speech.
