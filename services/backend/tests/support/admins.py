"""Create subscription owners with real role references in isolated databases."""

from app.db.models import Admin, AdminRole


async def seed_admin(db, username: str, *, admin_id: int | None = None, used_traffic: int = 0) -> Admin:
    role = AdminRole(name=f"role-{username}")
    db.add(role)
    await db.flush()
    admin = Admin(username=username, hashed_password="unused", role_id=role.id, used_traffic=used_traffic)
    if admin_id is not None:
        admin.id = admin_id
    db.add(admin)
    await db.flush()
    return admin
