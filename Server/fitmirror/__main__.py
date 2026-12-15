"""Launch one bounded local application worker, respecting .env and environment."""

import os
import uvicorn
from . import config  # Loads Server/.env before reading host/port.

if __name__ == "__main__":
    uvicorn.run(
        "fitmirror.main:app",
        host=os.environ.get("HOST", "127.0.0.1"),
        port=int(os.environ.get("PORT", "8000")),
        workers=1,
        ws_max_size=16777216,
        ws_max_queue=1,
        timeout_keep_alive=5,
    )
