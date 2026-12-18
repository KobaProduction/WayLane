import re
from uuid import UUID

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload, with_expression
from sqlalchemy.orm.attributes import set_committed_value

from app.db.models import (
    Group,
    ProxyInbound,
    Subscription,
    inbounds_groups_association,
    subscriptions_groups_association,
    template_group_association,
)
from app.models.group import (
    GroupCreate,
    GroupListQuery,
    GroupModify,
    GroupSimpleListQuery,
    GroupSimpleSortField,
    GroupSimpleSortOption,
)

from .admin_role import remove_ids_from_role_access
from .host import upsert_inbounds


def _build_group_simple_sort_clause(sort_option: GroupSimpleSortOption):
    field_map = {
        GroupSimpleSortField.id: Group.id,
        GroupSimpleSortField.group_name: Group.name,
    }
    column = field_map[sort_option.field]
    return column.desc() if sort_option.value.startswith("-") else column.asc()


async def get_inbounds_by_tags(db: AsyncSession, tags: list[str]) -> list[ProxyInbound]:
    """
    Retrieves or creates inbounds by their tags using efficient bulk upsert.
    """
    inbounds_map = await upsert_inbounds(db, tags)
    # Return in the same order as input tags
    return [inbounds_map[tag] for tag in tags]


async def load_group_attrs(
    db: AsyncSession, group: Group, *, load_total_users: bool = True, load_inbounds: bool = True
):
    if load_total_users:
        # Count memberships in SQL instead of hydrating every Group.subscriptions row.
        total_users = (
            await db.execute(
                select(func.count(subscriptions_groups_association.c.subscription_uuid)).where(
                    subscriptions_groups_association.c.groups_id == group.id
                )
            )
        ).scalar_one()
        set_committed_value(group, "_total_users_query", total_users)
    if load_inbounds:
        await group.awaitable_attrs.inbounds


async def get_group_by_id(db: AsyncSession, group_id: int) -> Group | None:
    """
    Retrieves a group by its ID, with its inbounds and a SQL-computed total_users.

    Args:
        db (AsyncSession): The database session.
        group_id (int): The ID of the group to retrieve.

    Returns:
        Optional[Group]: The Group object if found, None otherwise.
    """
    stmt = (
        select(Group)
        .where(Group.id == group_id)
        .options(with_expression(Group._total_users_query, Group.total_users), selectinload(Group.inbounds))
    )
    return (await db.execute(stmt)).unique().scalar_one_or_none()


async def create_group(db: AsyncSession, group: GroupCreate) -> Group:
    """
    Creates a new group in the database.

    Args:
        db (AsyncSession): The database session.
        group (GroupCreate): The group creation model containing group details.

    Returns:
        Group: The newly created Group object.
    """
    db_group = Group(
        name=group.name,
        inbounds=await get_inbounds_by_tags(db, group.inbound_tags),
        is_disabled=group.is_disabled,
    )
    db.add(db_group)
    await db.commit()
    await db.refresh(db_group)
    await load_group_attrs(db, db_group)
    return db_group


def _group_name_matches(db: AsyncSession, term: str):
    if db.get_bind().dialect.name == "sqlite":
        # SQLite's lower()/NOCASE handle only ASCII. SQLAlchemy's SQLite
        # REGEXP uses Unicode-aware Python re.search; the pattern is a bound literal.
        return Group.name.regexp_match("(?i)" + re.escape(term))
    return Group.name.icontains(term, autoescape=True)


async def get_group(db: AsyncSession, query: GroupListQuery) -> tuple[list[Group], int]:
    """
    Retrieves a list of groups with optional pagination.

    Args:
        db (AsyncSession): The database session.
        query: Structured group list query.

    Returns:
        tuple: A tuple containing:
            - list[Group]: A list of Group objects
            - int: The total count of groups
    """
    base = select(Group)
    if query.ids is not None:
        base = base.where(Group.id.in_(query.ids))
    if query.search and (term := query.search.strip()):
        base = base.where(_group_name_matches(db, term))
    count = (await db.execute(select(func.count()).select_from(base.subquery()))).scalar_one()
    groups = base.options(with_expression(Group._total_users_query, Group.total_users), selectinload(Group.inbounds))
    groups = groups.order_by(func.lower(Group.name), Group.id).offset(query.offset)
    if query.limit:
        groups = groups.limit(query.limit)
    return (await db.execute(groups)).unique().scalars().all(), count


async def get_groups_simple(
    db: AsyncSession,
    query: GroupSimpleListQuery,
) -> tuple[list[tuple[int, str]], int]:
    """
    Retrieves lightweight group data with only id and name.

    Args:
        db: Database session.
        query: Structured lightweight group query.

    Returns:
        Tuple of (list of (id, name) tuples, total_count).
    """
    stmt = select(Group.id, Group.name)

    if query.ids is not None:
        stmt = stmt.where(Group.id.in_(query.ids))
    if query.search:
        stmt = stmt.where(Group.name.ilike(f"%{query.search}%"))

    if query.sort:
        stmt = stmt.order_by(*[_build_group_simple_sort_clause(sort_option) for sort_option in query.sort])

    # Get count BEFORE pagination (always)
    count_stmt = select(func.count()).select_from(stmt.subquery())
    total = (await db.execute(count_stmt)).scalar()

    # Apply pagination or safety limit
    if not query.all:
        if query.offset:
            stmt = stmt.offset(query.offset)
        if query.limit:
            stmt = stmt.limit(query.limit)
    else:
        stmt = stmt.limit(10000)  # Safety limit when all=true

    # Execute and return
    result = await db.execute(stmt)
    rows = result.all()

    return rows, total


async def get_groups_by_ids(
    db: AsyncSession,
    group_ids: list[int],
    *,
    load_users: bool = True,
    load_inbounds: bool = True,
) -> list[Group]:
    """
    Retrieves a list of groups by their IDs.

    Args:
        db (AsyncSession): The database session.
        group_ids (list[int]): The IDs of the groups to retrieve.

    Returns:
        list[Group]: A list of Group objects.
    """
    if not group_ids:
        return []

    stmt = select(Group).where(Group.id.in_(group_ids))
    options = []
    if load_users:
        options.append(selectinload(Group.subscriptions))
    if load_inbounds:
        options.append(selectinload(Group.inbounds))
    if options:
        stmt = stmt.options(*options)

    groups = (await db.execute(stmt)).unique().scalars().all()
    groups_by_id = {group.id: group for group in groups}

    # Preserve input order and duplicate semantics.
    return [groups_by_id[group_id] for group_id in group_ids if group_id in groups_by_id]


async def modify_group(db: AsyncSession, db_group: Group, modified_group: GroupModify) -> Group:
    """
    Modify an existing group with new information.

    Args:
        db (AsyncSession): The database session.
        dbgroup (Group): The Group object to be updated.
        modified_group (GroupModify): The modification model containing updated group details.

    Returns:
        Group: The updated Group object.
    """

    if modified_group.inbound_tags is not None:
        inbounds = await get_inbounds_by_tags(db, modified_group.inbound_tags)
        db_group.inbounds = inbounds
    if db_group.name != modified_group.name:
        db_group.name = modified_group.name
    if modified_group.is_disabled is not None:
        db_group.is_disabled = modified_group.is_disabled

    # No commit: the caller allocates WireGuard addresses for the members first and commits both together.
    await db.flush()
    await db.refresh(db_group)
    await load_group_attrs(db, db_group)
    return db_group


async def get_group_subscription_uuids(db: AsyncSession, group_ids: list[int]) -> list[str]:
    """Distinct usernames of the members of any of the groups, without hydrating Subscription rows."""
    uuids: set[UUID] = set()
    # 10k group ids per query: asyncpg caps a statement at 32767 bind parameters.
    for start in range(0, len(group_ids), 10_000):
        stmt = (
            select(Subscription.uuid)
            .join(subscriptions_groups_association, subscriptions_groups_association.c.subscription_uuid == Subscription.uuid)
            .where(subscriptions_groups_association.c.groups_id.in_(group_ids[start : start + 10_000]))
            .distinct()
        )
        uuids.update((await db.execute(stmt)).scalars())
    return list(uuids)


async def remove_group(db: AsyncSession, dbgroup: Group):
    """
    Removes a group from the database.

    Args:
        db (AsyncSession): The database session.
        dbgroup (Group): The Group object to be removed.
    """
    # db.delete(dbgroup) would load Group.subscriptions and delete the association rows one by one.
    await remove_groups(db, [dbgroup.id])


async def remove_groups(db: AsyncSession, group_ids: list[int]) -> None:
    """
    Removes multiple groups from the database by ID.

    Args:
        db (AsyncSession): Database session.
        group_ids (list[int]): List of group IDs to remove.
    """
    if not group_ids:
        return

    await db.execute(
        delete(subscriptions_groups_association).where(subscriptions_groups_association.c.groups_id.in_(group_ids))
    )
    await db.execute(delete(template_group_association).where(template_group_association.c.group_id.in_(group_ids)))
    await db.execute(delete(inbounds_groups_association).where(inbounds_groups_association.c.group_id.in_(group_ids)))
    await db.execute(delete(Group).where(Group.id.in_(group_ids)))
    await remove_ids_from_role_access(db, "allowed_group_ids", group_ids)
    await db.commit()
