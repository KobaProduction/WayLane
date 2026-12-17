"""Created on the first explicit scheduler access, not on import of a domain."""

from apscheduler.schedulers.asyncio import AsyncIOScheduler

scheduler = AsyncIOScheduler(job_defaults={"max_instances": 30}, timezone="UTC")
