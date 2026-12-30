"""Controlled stdout and timing fixture for subprocess tests."""
import json
import sys
import time

if json.load(sys.stdin).get("flood"):
    sys.stdout.write("x" * 300000)
else:
    time.sleep(15)
