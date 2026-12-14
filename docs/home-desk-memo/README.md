# Calmer morning Home with Desk and Memo views

Partners get a calmer Home: a Desk that reads the day across one ribbon and opens the move that matters most, and a Memo for mornings when one column is enough. Both use the Home data and actions that already work, so the change is all screen and no Engine.

- Issue: [#3080](https://github.com/DoctorCRE/doctorcre-engine/issues/3080), part of #2732
- Boundaries: Home's own screen code, styles, tests and the Home screen brief. It leaves the Engine, the database, the Home read, every move action, the Doc companion, Partner Cover, the standalone Inbox and shared styles and tokens alone.

| Page                                 | Holds                                                                  |
| ------------------------------------ | ---------------------------------------------------------------------- |
| [index.html](index.html)             | The drawing the owner approves                                         |
| [flows.md](flows.md)                 | Every drawn step, with stable IDs                                      |
| [current-state.md](current-state.md) | Keep or drop, and the base probes                                      |
| [plan.json](plan.json)               | The base commit, and each slice's lane, steps, files and prerequisites |
| [questions.md](questions.md)         | Open owner decisions                                                   |
| [decisions.md](decisions.md)         | Settled rulings                                                        |
| [glossary.md](glossary.md)           | Terms                                                                  |
| [verification.md](verification.md)   | The synthetic scenario and projection checks                           |
