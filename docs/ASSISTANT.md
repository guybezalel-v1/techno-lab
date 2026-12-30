# The assistant

Requests in plain language become **instructions**: small JSON objects that name one change each. Whoever writes them, they
are checked against a schema and applied by the same code, as a single step that undo takes back.

```json
{
  "reply": "Darker bass, longer build.",
  "instructions": [
    { "op": "set_param", "channel": "bass", "param": "cut", "change": -0.15 },
    { "op": "resize_section", "type": "build", "bars": 16 }
  ]
}
```

- **Built-in rules** (`src/core/commands.ts`) are the default. They need no model, no download and no connection.
- **Ollama:** install it, pull a model (`ollama pull llama3.1`), and start it so that it accepts requests from the page:
  `OLLAMA_ORIGINS=http://localhost:5173 ollama serve`, or with the address of your own site. Then choose it under
  Settings > Assistant and press Connect.
- **Other servers** that speak the OpenAI protocol, such as LM Studio, llama.cpp or vLLM, work the same way. Turn on CORS.
- **Claude** appears as a choice only when the app is opened as an artifact inside Claude.

A model gets a short description of the track, the list of operations and the schema (`src/ai/brief.ts`). It never touches
the project itself. Answers are parsed leniently and validated strictly: an instruction that does not fit is left out and
the others are kept. If the model fails, is unreachable or answers nonsense, the built-in rules take over and the message
says why.

A page served over HTTPS may only call `http://localhost`, not other machines on your network. For those, open the studio
over plain HTTP or put the model server behind HTTPS.

The schema is `INSTRUCTION_SCHEMA` in `src/core/instructions.ts`. The operations are:

- set_tempo(bpm): Change the tempo
- set_key(root?, scale?): Change the key and move every melodic part with it
- set_swing(amount): Swing, 0 straight to 1 hard shuffle
- set_param(channel, param, value?, change?): Turn a knob on a channel. Give either value or change
- set_master(param, value?, change?): Turn a knob on the master, reverb or delay. Give either value or change
- mute(channel, muted): Switch a channel off or on
- rewrite(channel, character?, keep_sound?): Write new patterns for a channel
- variations(channel, count): Add variations of the selected pattern as new slots
- write_notes(channel, name?, length, notes): Write a pattern note by note into a new slot
- feature(channel, sections, on): Bring a channel into some sections, or take it out of them
- automate(channel, param, section, from, to): Sweep a knob across every section of one kind. from and to are offsets from the knob position
- transition(into, style): Change how the music moves into a section
- feel(section?, energy?, darkness?, atmosphere?, complexity?): Shift the feel of the whole track or of one kind of section
- add_section(type, bars, after?): Insert a section
- remove_section(type): Remove the last section of this kind
- resize_section(type, bars): Set the length of every section of this kind
- new_track(genre, bpm?, root?, scale?, minutes?, energy?, darkness?, atmosphere?, complexity?, breakdown?, drops?): Compose a new track
