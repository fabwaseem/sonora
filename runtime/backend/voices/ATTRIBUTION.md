# Built-in voice attribution

Most built-in reference clips are **CC0 / public-domain** LibriVox (and
Archive.org) readings, sourced from the curated
[OwenTyme/voice-zero](https://github.com/OwenTyme/voice-zero) collection
(noise-reduced, trimmed ~7–12 s for zero-shot TTS).

Regenerate with:

```bash
python -m backend.scripts.fetch_builtin_voices
```

| Voice ID | Display | Reader | Accent (approx.) | Upstream file |
| -------- | ------- | ------ | ---------------- | ------------- |
| en_Linda | Linda | Linda Johnson | American | linda_johnson.flac |
| en_Janelle | Janelle | A. Janelle Risa | American | a_janelle_risa.flac |
| en_Cori | Cori | Cori Samuel | English (UK) | cori_samuel.flac |
| en_Annie | Annie | Annie Coleman Rothenberg | American | annie_coleman_rothenberg.flac |
| en_Amy | Amy | Amy Koenig | American | amy_koenig.flac |
| en_Jodi | Jodi | Jodi Krangle | American | jodi_krangle.flac |
| en_Kristen | Kristen | Kristen McQuillin | American | kristen_mcquillin.flac |
| en_Karen | Karen | Karen Savage | American | karen_savage.flac |
| en_Emily | Emily | Emily Anderson | American | emily_anderson.flac |
| en_Christine | Christine | Christine Blachford | English (UK) | christine_blachford.flac |
| en_Annise | Annise | Annise | Australian | annise.flac |
| en_Lucy | Lucy | Lucy Burgoyne | English (UK) | lucy_burgoyne.flac |
| en_Maria | Maria | Maria Kasper | American | maria_kasper.flac |
| en_Ruth | Ruth | Ruth Golding | English (UK) | ruth_golding.flac |
| en_Phil | Phil | Phil Chenevert | American | phil_chenevert.flac |
| en_Alan | Alan | Alan Davis Drake | American (NYC) | alan_davis_drake.flac |
| en_Mark | Mark | Mark Nelson | American | mark_nelson.flac |
| en_David | David | David Wales | American | david_wales.flac |
| en_George | George | George Fairchild | American | george_fairchild.flac |
| en_Clark | Clark | David Clark | English (UK) | david_clark.flac |
| en_Ian | Ian | Ian Skillen | Scottish | ian_skillen.flac |
| en_Graeme | Graeme | Graeme Dunlop | Australian | graeme_dunlop.flac |
| en_Jason | Jason | Jason Mayoff | American | jason_mayoff.flac |
| en_Donald | Donald | Donald Malone | American (Midwest) | donald_malone.flac |
| en_Simon | Simon | Simon Evers | English (UK) | simon_evers.flac |
| en_Peter | Peter | Peter Yearsley | English (UK) | peter_yearsley.flac |
| en_Robert | Robert | Robert Garrison | American | robert_garrison.flac |
| en_Steve | Steve | Steve Lawrence | American | steve_lawrence.flac |

`en_Amelia` and `en_Mike` are legacy studio demos (not from voice-zero).
