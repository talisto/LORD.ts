# Web UI choice labels

An LDY script can supply descriptive buttons for existing `@choice` commands
using ordinary LDY comment lines placed directly above the choice:

```ldy
; @choice-label A Visit the map seller
; @choice-label B Browse the apothecary
@choice AB   `0Which stall? [`0AB`2]
```

Each marker maps one uppercase choice key to a plain-text label. The marker is
an LDY comment, so the LORD interpreter ignores it and the script runs
unchanged. Labels must be separated from the `@choice` only by comments or
blank lines. If another command appears first, the pending labels are dropped.

Labels are matched to the following `@choice` by key, not by line number or
question text. Reordering or inserting unrelated lines elsewhere does not
affect them. When a `@choice` options list changes, update or remove labels for
keys that are no longer offered; extra keys are ignored. Choices without
markers keep the default labels, including `Yes` and `No` for `YN` and `NY`.

Markers inside `@display` are not treated as labels because comments are part
of the displayed text there. See
[Twilight Market](3rdparty/twilight-market.ldy) for examples covering all six
menus. The LDY script still controls the question shown to the player,
keyboard shortcuts, default key, and branches.
