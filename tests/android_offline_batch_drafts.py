"""Recover an unconfirmed batch after process death on a disposable emulator."""
from android_comic_release import wait_for
from android_offline_issue_batch import main
from android_session import enter_room


def resume(adb, origin, tap, visible):
    wait_for(lambda: visible("已存本机 · 保留 30 天"), "selection saved")
    enter_room(adb, origin, offline=True)
    tap("续选漏读")
    wait_for(lambda: visible("已选 3 / 3"), "restored selection after process death")
    print("PASS forced restart with three unconfirmed issues, resumed from the shelf", flush=True)


if __name__ == "__main__":
    main(resume)
