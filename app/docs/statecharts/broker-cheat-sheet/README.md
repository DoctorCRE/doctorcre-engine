# Broker cheat sheet

A revision preserves the broker's notes separately from generated itinerary facts. Regeneration refreshes the facts while preserving edits, including when regeneration fails. History is read-only.

The model checks session retirement across editing, save, conflict recovery, regeneration and history. It abstracts note and fact values, network scheduling and database isolation. Use the adjacent chart, model, config and mapping to regenerate the statechart in a scratch directory.
