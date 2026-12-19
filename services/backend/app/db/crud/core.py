from sqlalchemy import case, delete, func, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core_ordering.application import CoreOrdering
from app.core_ordering.domain import CoreOrderPosition
from app.db.base import begin_immediate_if_sqlite
from app.db.models import CoreConfig, CoreType, Node, core_editor_history
from app.models.core import (
    CoreCreate,
    CoreListQuery,
    CoreSimpleListQuery,
    CoreSimpleSortField,
    CoreSimpleSortOption,
)


def _build_core_simple_sort_clause(sort_option: CoreSimpleSortOption):
    field_map = {
        CoreSimpleSortField.id: CoreConfig.id,
        CoreSimpleSortField.core_name: CoreConfig.name,
        CoreSimpleSortField.created_at: CoreConfig.created_at,
    }
    column = field_map[sort_option.field]
    return column.desc() if sort_option.value.startswith("-") else column.asc()


def active_numeric_cores():
    return or_(CoreConfig.type == CoreType.xray, CoreConfig.type.is_(None))


async def get_core_config_by_id(db: AsyncSession, core_id: int) -> CoreConfig | None:
    """
    Retrieves a core configuration by its ID.

    Args:
        db (AsyncSession): The database session.
        core_id (int): The ID of the core configuration to retrieve.

    Returns:
        Optional[CoreConfig]: The CoreConfig object if found, None otherwise.
    """
    query = select(CoreConfig).where(CoreConfig.id == core_id, active_numeric_cores())
    return (await db.execute(query)).unique().scalar_one_or_none()


async def create_core_config(
    db: AsyncSession, core_config: CoreCreate, *, inventory_write_started: bool = False,
) -> CoreConfig:
    """
    Creates a new core configuration in the database.

    Args:
        db (AsyncSession): The database session.
        core_config (CoreCreate): The core configuration creation model containing core details.

    Returns:
        CoreConfig: The newly created CoreConfig object.
    """
    if not inventory_write_started:
        await begin_immediate_if_sqlite(db)
    next_sort_order = (await db.execute(select(func.coalesce(func.max(CoreConfig.sort_order), -1) + 1))).scalar_one()
    db_core_config = CoreConfig(
        name=core_config.name,
        type=core_config.type,
        config=core_config.config,
        exclude_inbound_tags=core_config.exclude_inbound_tags or set(),
        fallbacks_inbound_tags=core_config.fallbacks_inbound_tags or set(),
        sort_order=next_sort_order,
    )
    db.add(db_core_config)
    await db.commit()
    await db.refresh(db_core_config)
    return db_core_config


class CoreRevisionConflict(Exception):
    """The saved configuration changed since the editor loaded it."""


async def begin_core_projection_command(db: AsyncSession) -> None:
    """Start a projection command after authentication and before any command writes."""
    if db.bind is not None and db.bind.dialect.name == "sqlite" and (db.new or db.dirty or db.deleted):
        raise RuntimeError("Core projection must start before staging writes")
    await begin_immediate_if_sqlite(db)


async def lock_core_config_for_projection(
    db: AsyncSession, core_id: int, *, shared: bool = False,
) -> CoreConfig | None:
    """Lock and reload one Core on the caller's transaction; do not commit."""
    result = await db.execute(
        select(CoreConfig)
        .where(CoreConfig.id == core_id, active_numeric_cores())
        .with_for_update(read=shared)
        .execution_options(populate_existing=True)
    )
    return result.scalar_one_or_none()


async def stage_core_config_revision(db: AsyncSession, core: CoreConfig, expected: int, fields: dict) -> None:
    """Store the next Core configuration and its prior protected snapshot without committing."""
    from app.db.editor_history import remember

    if expected != core.revision:
        raise CoreRevisionConflict
    previous = {
        "name": core.name, "config": core.config,
        "exclude_inbound_tags": sorted(core.exclude_inbound_tags or []),
        "fallbacks_inbound_tags": sorted(core.fallbacks_inbound_tags or []),
    }
    result = await db.execute(
        update(CoreConfig)
        .where(CoreConfig.id == core.id, CoreConfig.revision == expected, active_numeric_cores())
        .values(**fields, revision=expected + 1)
        .execution_options(synchronize_session=False)
    )
    if result.rowcount != 1:
        raise CoreRevisionConflict
    if core.type in (None, CoreType.xray):
        await remember(db, core.id, expected, previous)


async def modify_core_config(
    db: AsyncSession, db_core_config: CoreConfig, modified_core_config: CoreCreate
) -> CoreConfig:
    """Persist an ordinary editor revision as one command."""
    fields = modified_core_config.model_dump(exclude_none=True, exclude={"expected_revision"})
    # Compatibility only: older API integrations can omit the revision. Native
    # editors must submit their loaded revision, never derive it from a new read.
    expected = modified_core_config.expected_revision
    if expected is None:
        expected = db_core_config.revision
    try:
        await stage_core_config_revision(db, db_core_config, expected, fields)
    except CoreRevisionConflict:
        await db.rollback()
        raise
    await db.commit()
    await db.refresh(db_core_config)
    return db_core_config


async def _stage_sqlite_core_history_cascade(db: AsyncSession, core_ids: list[int]) -> None:
    # SQLite deployments without FK enforcement still honor the schema's Core-history cascade.
    if db.bind is not None and db.bind.dialect.name == "sqlite":
        await db.execute(delete(core_editor_history).where(core_editor_history.c.xray_id.in_(core_ids)))


async def remove_core_config(db: AsyncSession, db_core_config: CoreConfig) -> None:
    """
    Removes a core configuration from the database.

    Args:
        db (AsyncSession): The database session.
        db_core_config (CoreConfig): The CoreConfig object to be removed.
    """
    await db.execute(update(Node).where(Node.core_config_id == db_core_config.id).values(core_config_id=None))
    await _stage_sqlite_core_history_cascade(db, [db_core_config.id])
    await db.delete(db_core_config)
    await db.commit()


async def get_core_configs(db: AsyncSession, query: CoreListQuery) -> tuple[list[CoreConfig], int]:
    """
    Retrieves a list of core configurations with optional pagination.

    Args:
        db (AsyncSession): The database session.
        offset (int, optional): The number of records to skip (for pagination).
        limit (int, optional): The maximum number of records to return.

    Returns:
        tuple: A tuple containing:
            - list[CoreConfig]: A list of CoreConfig objects
            - int: The total count of core configurations
    """
    stmt = select(CoreConfig).where(active_numeric_cores()).order_by(CoreConfig.sort_order.asc(), CoreConfig.id.asc())
    if query.type is not None:
        stmt = stmt.where(CoreConfig.type == query.type)
    if query.ids:
        stmt = stmt.where(CoreConfig.id.in_(query.ids))
    if query.offset:
        stmt = stmt.offset(query.offset)
    if query.limit:
        stmt = stmt.limit(query.limit)

    all_core_configs = (await db.execute(stmt)).scalars().all()
    return all_core_configs, len(all_core_configs)


async def get_unsupported_core_metadata(db: AsyncSession, offset: int, limit: int) -> tuple[list, int]:
    legacy = CoreConfig.type.in_((CoreType.wg, CoreType.singbox, CoreType.mtproto))
    total = await db.scalar(select(func.count()).select_from(CoreConfig).where(legacy))
    rows = await db.execute(
        select(CoreConfig.id, CoreConfig.name, CoreConfig.type)
        .where(legacy).order_by(CoreConfig.sort_order, CoreConfig.id).offset(offset).limit(limit)
    )
    return list(rows), total or 0


async def get_cores_simple(
    db: AsyncSession,
    query: CoreSimpleListQuery,
) -> tuple[list[tuple[int, str, str | None]], int]:
    """
    Retrieves lightweight core data with only id, name and type.

    Args:
        db: Database session.
        offset: Number of records to skip.
        limit: Number of records to retrieve.
        search: Search term for core name.
        sort: Sort options.
        skip_pagination: If True, ignore offset/limit and return all records (max 1,000).

    Returns:
        Tuple of (list of (id, name, type) tuples, total_count).
    """
    stmt = _simple_core_query(query)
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


def _simple_core_query(query: CoreSimpleListQuery):
    stmt = select(CoreConfig.id, CoreConfig.name, CoreConfig.type).where(active_numeric_cores())

    if query.ids:
        stmt = stmt.where(CoreConfig.id.in_(query.ids))
    if query.search:
        stmt = stmt.where(CoreConfig.name.ilike(f"%{query.search}%"))

    if query.sort:
        sort_clauses = [_build_core_simple_sort_clause(sort_option) for sort_option in query.sort]
        sort_clauses.append(CoreConfig.id.asc())
        stmt = stmt.order_by(*sort_clauses)
    else:
        stmt = stmt.order_by(CoreConfig.sort_order.asc(), CoreConfig.id.asc())

    return stmt


class _SqlCoreOrderStore:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def lock(self, ordered_ids: list[int]) -> list[int]:
        await begin_immediate_if_sqlite(self.db)
        result = await self.db.execute(
            select(CoreConfig.id)
            .where(CoreConfig.id.in_(ordered_ids), active_numeric_cores())
            .order_by(CoreConfig.id.asc())
            .with_for_update()
        )
        return list(result.scalars())

    async def current_positions(self, ordered_ids: list[int]) -> list[CoreOrderPosition]:
        result = await self.db.execute(
            select(CoreConfig.id, CoreConfig.sort_order)
            .where(CoreConfig.id.in_(ordered_ids))
            .order_by(CoreConfig.sort_order.asc(), CoreConfig.id.asc())
        )
        return [CoreOrderPosition(core_id, sort_order) for core_id, sort_order in result.all()]

    async def set_positions(self, positions: dict[int, int]) -> None:
        await self.db.execute(
            update(CoreConfig)
            .where(CoreConfig.id.in_(list(positions)))
            .values(sort_order=case(positions, value=CoreConfig.id))
        )

    async def commit(self) -> None:
        await self.db.commit()


async def reorder_core_configs(db: AsyncSession, ordered_ids: list[int]) -> bool:
    """Reorder the requested cores while preserving non-requested positions."""
    return await CoreOrdering(_SqlCoreOrderStore(db)).reorder(ordered_ids)


async def remove_cores(db: AsyncSession, core_ids: list[int]) -> None:
    """
    Removes multiple cores from the database by ID.

    Args:
        db (AsyncSession): Database session.
        core_ids (list[int]): List of core IDs to remove.
    """
    if not core_ids:
        return

    await db.execute(update(Node).where(Node.core_config_id.in_(core_ids)).values(core_config_id=None))
    await _stage_sqlite_core_history_cascade(db, core_ids)
    await db.execute(delete(CoreConfig).where(CoreConfig.id.in_(core_ids)))
    await db.commit()
