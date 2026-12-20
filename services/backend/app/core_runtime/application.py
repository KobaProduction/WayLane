"""Advance a committed Core switch one step at a time."""

from app.core_runtime.domain.switch import RECOVERY, SwitchFailed
from app.core_runtime.ports import SwitchStore


async def advance_switch(job: SwitchStore) -> None:
    step = job.step
    if step.phase == "staging":
        if step.expired:
            return await job.save("error")
        if not await job.prepared():
            return
        if step.detached:
            return await job.install()
        await job.stop()
    elif step.phase in {"stopping", "removing"}:
        await after_stop(job)
    elif step.phase in RECOVERY:
        await after_recovery(job)
    elif step.expired:
        raise SwitchFailed("switch_expired")
    elif step.phase == "checking":
        await job.confirm_blaze()
    else:
        await after_install(job)


async def after_stop(job: SwitchStore) -> None:
    removing = job.step.phase == "removing"
    status = await job.stop_status(removing)
    if status == "error" or job.step.expired:
        return await job.fail()
    if status != "stopped":
        return
    if removing:
        if not job.step.same:
            await job.retire(job.step.target)
        return await job.restore(job.step.restoration())
    await job.install()


async def after_install(job: SwitchStore) -> None:
    status = await job.target_status()
    if status == "error":
        raise SwitchFailed("install_failed")
    if status != "running":
        return
    action = job.step.after_install(await job.selected())
    if action == "apply_xray":
        await job.apply_xray()
    elif action == "prepare_blaze":
        await job.prepare_blaze()
    else:
        await job.verify_assignment()
        if not job.step.same:
            await job.retire(job.step.source)
        await job.save("ok")


async def after_recovery(job: SwitchStore) -> None:
    decision = job.step.recovered(await job.recovery_status())
    if decision == "fail":
        return await job.fail()
    if decision == "apply_previous":
        return await job.restore_config()
    if decision == "restored":
        await job.save("restored")


async def recover_switch(job: SwitchStore) -> None:
    step = job.step
    if step.phase == "staging":
        return await job.save("error")
    if step.phase in RECOVERY:
        return await job.fail()
    if step.phase == "stopping":
        if await job.stop_status(False) != "stopped":
            return await job.fail()
        return await job.restore(step.restoration())
    await job.remove_failed()
