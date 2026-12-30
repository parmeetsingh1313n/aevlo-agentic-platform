"""Run Uvicorn on a private ephemeral socket for the lifetime of the dev parent."""

import asyncio
import socket
import sys

import uvicorn
from fastapi import FastAPI


async def serve(app: FastAPI) -> None:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        server = uvicorn.Server(
            uvicorn.Config(app, access_log=False, log_level="warning", timeout_graceful_shutdown=2)
        )
        task = asyncio.create_task(server.serve(sockets=[sock]))
        while not server.started and not task.done():
            await asyncio.wait({task}, timeout=0.025)
        if server.started:
            print(f"http://127.0.0.1:{sock.getsockname()[1]}", flush=True)
            await asyncio.to_thread(sys.stdin.buffer.read, 1)
            server.should_exit = True
        await task


if __name__ == "__main__":
    from .main import app

    asyncio.run(serve(app))
