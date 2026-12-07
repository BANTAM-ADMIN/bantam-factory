"""Headless adapter for the installed CUI GPU lease and media workflows."""

import asyncio
import fcntl
import json
import os
from pathlib import Path
import sys
import time

root, site, spool = map(Path, sys.argv[1:4])
sys.path.insert(0, str(root))
os.environ["CUI_STAGE_DATA"] = str(spool)
from STUDIO_REFACTOR.backend.local_gpu import GPU, COMFY
from STUDIO_REFACTOR.backend.local_media import Media, parse
from STUDIO_REFACTOR.backend import opening_image


class HeadlessGPU(GPU):
    async def sleep_comfy(self, *, deep=False):
        # A headless installation can have the renderer without the CoverKit API.
        # Its /free endpoint offloads the weights. Leave reusable CPU caches warm.
        if self.token:
            return await super().sleep_comfy(deep=deep)
        from aiohttp import ClientConnectorError

        try:
            await self.json("GET", COMFY + "/queue", timeout=3)
        except ClientConnectorError:
            return
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            queue = await self.json("GET", COMFY + "/queue", timeout=4)
            if not queue["queue_running"] and not queue["queue_pending"]:
                async with self.session.post(
                    COMFY + "/free", json={"unload_models": True, "free_memory": deep}
                ) as response:
                    response.raise_for_status()
                for _ in range(12):
                    stats = await self.json("GET", COMFY + "/system_stats", timeout=4)
                    if stats["devices"][0]["vram_free"] >= 20.5 * 1024**3:
                        return
                    await asyncio.sleep(0.15)
            else:
                await asyncio.sleep(0.25)
        raise RuntimeError("Renderer did not release the GPU for Qwen")


async def stage_batch(gpu, requests, stage="http://127.0.0.1:8011"):
    """Use Stage's existing queue when it already owns the card."""
    from aiohttp import ClientConnectorError

    try:
        status = await gpu.json("GET", stage + "/stage/api/status", timeout=3)
    except ClientConnectorError as error:
        if isinstance(error.os_error, ConnectionRefusedError):
            return None
        raise
    if "gpu" not in status or "model" not in status:
        raise RuntimeError("The service on the Stage port is not a CUI GPU coordinator")

    async def json_request(path, **kwargs):
        async with gpu.session.post(
            stage + path, allow_redirects=False, **kwargs
        ) as response:
            response.raise_for_status()
            return await response.json()

    async def collect(key, kind):
        async with asyncio.timeout(1800):
            while True:
                row = await gpu.json(
                    "GET", stage + "/stage/api/jobs/" + key, timeout=10
                )
                if row["status"] in ("done", "failed", "skipped"):
                    break
                await asyncio.sleep(0.2)
        if row["status"] == "done":
            name = key + (".mp4" if kind == "video" else ".png")
            async with gpu.session.get(
                stage + "/stage/media/" + name, allow_redirects=False
            ) as response:
                response.raise_for_status()
                with (spool / name).open("xb") as output:
                    async for chunk in response.content.iter_chunked(1024 * 1024):
                        output.write(chunk)
        return dict(
            id=key, kind=kind, status=row["status"], detail=row.get("detail", "")
        )

    pending = []
    try:
        for item in requests:
            video = item["kind"] == "video"
            source = None
            if item.get("source"):
                image = (site / item["source"]).resolve()
                if (
                    not image.is_relative_to(site)
                    or image.stat().st_size > 24 * 1024**2
                ):
                    raise ValueError("Invalid image reference")
                source = (
                    await json_request(
                        "/stage/api/touch/images", data=image.read_bytes()
                    )
                )["id"]
            if video:
                body = dict(
                    kind="video",
                    model="minimax",
                    source=source,
                    prompt=item["prompt"],
                    size=item.get("size", "fast"),
                    seconds=item.get("seconds", 2),
                    orientation=item.get("orientation", "landscape"),
                )
                row = await json_request("/stage/api/jobs", json=body)
            else:
                body = dict(
                    source=source,
                    model=item.get("model") or ("qwen" if source else "krea"),
                    image_size=item.get("size", "704x384"),
                    prompt=item["prompt"],
                )
                row = await json_request("/stage/api/touch/images", json=body)
            key = row["id"]
            if len(key) != 32 or any(c not in "0123456789abcdef" for c in key):
                raise ValueError("Invalid Stage job id")
            pending.append(asyncio.create_task(collect(key, item["kind"])))
        rows = await asyncio.gather(*pending)
        print(json.dumps({"readyAssets": rows}), flush=True)
    finally:
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
            state = await json_request("/stage/api/power", json={"mode": "text"})
            if state.get("state") != "ready":
                raise RuntimeError("Stage did not restore its text worker")
    current = await gpu.json("GET", stage + "/stage/api/status", timeout=5)
    return dict(rows=rows, handoff=current.get("timings", {}))


async def run(requests):
    gpu = HeadlessGPU()
    await gpu.start()
    media = Media(gpu)
    pending = []
    prepared = []
    try:
        online = await stage_batch(gpu, requests)
        if online is not None:
            return online
        if not await gpu.healthy():
            raise RuntimeError(
                "The configured CUI Qwen worker must be running before a handoff"
            )
        for item in requests:
            source = ""
            if item.get("source"):
                image = (site / item["source"]).resolve()
                if (
                    not image.is_relative_to(site)
                    or image.stat().st_size > 24 * 1024**2
                ):
                    raise ValueError("Invalid source image")
                source = media.import_opening(image.read_bytes())["id"]
            video = item.get("kind") == "video"
            model = (
                "minimax"
                if video
                else item.get("model") or ("qwen" if source else "krea")
            )
            args = parse(
                dict(
                    kind="video" if video else "image",
                    model=model,
                    prompt=item["prompt"],
                    source=source,
                    size=item.get("size", "fast") if video else "fast",
                    orientation=item.get("orientation", "landscape"),
                    seconds=item.get("seconds", 2),
                ),
                opening=not video,
            )
            if not video:
                if model not in ("krea", "moss", "qwen"):
                    raise ValueError("Supported still models are krea, moss and qwen")
                size = item.get("size", "704x384")
                if size not in opening_image.SIZES:
                    raise ValueError(
                        "Available image sizes: " + ", ".join(opening_image.SIZES)
                    )
                args.update(
                    opening_still=True, image_size=opening_image.SIZES[size], image_loras=[]
                )
            prepared.append(args)
        # Warm the renderer process without loading model weights. Queue all jobs before
        # yielding so CUI's last-job callback initiates exactly one return to Qwen.
        await gpu.ensure_renderer()
        # Factory calls participate in the OS lease. Also drain work already in
        # progress on the native gateway before giving the card to the renderer.
        from STUDIO_REFACTOR.backend.local_gpu import WORKER

        async with asyncio.timeout(300):
            while any(
                slot.get("is_processing")
                for slot in await gpu.json("GET", WORKER + "/slots")
            ):
                await asyncio.sleep(0.1)
        for args in prepared:
            pending.append(media.submit(args))
        await asyncio.gather(*(job for _, job in pending))
        rows = [
            dict(
                id=row["id"],
                kind=row["kind"],
                status=row["status"],
                detail=row["detail"],
            )
            for row, _ in pending
        ]
        # CUI has already scheduled the wake on the last render. Let Bantam copy
        # large clips while the text worker moves its weights back to VRAM.
        print(json.dumps({"readyAssets": rows}), flush=True)
    finally:
        try:
            if pending:
                await asyncio.gather(
                    *(job for _, job in pending), return_exceptions=True
                )
            if gpu.standby_task:
                await gpu.standby_task
            if (
                gpu.state in ("parking", "parked", "waking", "idle")
                and pending
                and not await gpu.healthy()
            ):
                await gpu.wake()
            if pending and not await gpu.healthy():
                raise RuntimeError("Qwen did not recover after the render")
        finally:
            await gpu.close()
    return dict(rows=rows, handoff=gpu.timings)


if __name__ == "__main__":
    requests = json.load(sys.stdin)
    file = Path(sys.argv[4])
    file.parent.mkdir(parents=True, exist_ok=True)
    with file.open("a") as lease, Path(str(file) + ".admission").open("a") as admission:
        fcntl.flock(admission, fcntl.LOCK_EX)
        fcntl.flock(lease, fcntl.LOCK_EX)
        fcntl.flock(admission, fcntl.LOCK_UN)
        print(json.dumps(asyncio.run(run(requests))), flush=True)
