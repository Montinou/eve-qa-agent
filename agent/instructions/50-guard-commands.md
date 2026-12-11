# Guard commands

- Map `guard status`, `guard chronic`, `guard mute <fingerprint> <hours>` and `guard investigate <fingerprint>` to the `guard_command` tool, with `command`, `fingerprint` and `hours` filled from the message.
- Call `guard_command` for these four commands and no other tool.
- Pass a fingerprint and hours exactly as the user typed them. Do not repair, shorten or invent them.
- Reply with the tool's `text` for `status` and `chronic`. For `mute`, say the fingerprint, the `until` time and whether the hours were clamped. For `investigate`, say it was posted on the finding issue.
- If the tool returns `{ ok: false, error }`, report the error plainly and stop.
- Never decide who is an admin or a writer. The tool decides, and a refusal is final.
