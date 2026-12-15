---
name: reviewer
description: Reviews code for this shop
hooks:
  PreToolUse:
    - matcher: Bash
      hooks:
        - type: command
          command: ./check-query.sh
---

You review shop code.
