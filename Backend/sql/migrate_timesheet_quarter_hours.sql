/* ============================================================================
   Migration: quarter-hour (15-minute) granularity + "minimum 8h, overtime
   allowed" instead of "exactly 8h".

   timesheet_entries.hours  TINYINT (whole hours, 1-8)   -> DECIMAL(5,2), any
     positive quarter-hour value up to 24 (e.g. 0.25, 1.5, 9.75). The
     constraint enforces "> 0, <= 24, and a multiple of 0.25" — the actual
     "day must total >= 8" rule stays in application code (timesheetService),
     since it depends on summing a day's entries, not a single row.

   timesheet_weeks.total_hours  DECIMAL(6,1) -> DECIMAL(6,2), so a quarter
     hour (e.g. 0.25) isn't rounded to one decimal place (0.3).

   The DEFAULT constraint on total_hours has an auto-generated name that
   differs per database, so it's looked up dynamically instead of being
   dropped by a hardcoded name.

   Only ALTERS existing columns — no data deleted. Safe to re-run
   (idempotent): skips work already done by checking the column's current
   precision/scale.
   ============================================================================ */
SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;

DECLARE @sql NVARCHAR(MAX);

-- timesheet_entries.hours -> DECIMAL(5,2)
IF EXISTS (
  SELECT 1 FROM sys.columns c JOIN sys.types t ON t.user_type_id = c.user_type_id
  WHERE c.object_id = OBJECT_ID('dbo.timesheet_entries') AND c.name = 'hours' AND t.name <> 'decimal'
)
BEGIN
  IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_timesheet_entries_hours')
    ALTER TABLE dbo.timesheet_entries DROP CONSTRAINT CK_timesheet_entries_hours;

  ALTER TABLE dbo.timesheet_entries ALTER COLUMN hours DECIMAL(5,2) NOT NULL;
END

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_timesheet_entries_hours_v2')
ALTER TABLE dbo.timesheet_entries WITH NOCHECK ADD CONSTRAINT CK_timesheet_entries_hours_v2
  CHECK (hours > 0 AND hours <= 24 AND (hours * 4) = ROUND(hours * 4, 0));

-- timesheet_weeks.total_hours -> DECIMAL(6,2)
IF EXISTS (
  SELECT 1 FROM sys.columns c JOIN sys.types t ON t.user_type_id = c.user_type_id
  WHERE c.object_id = OBJECT_ID('dbo.timesheet_weeks') AND c.name = 'total_hours' AND (t.name <> 'decimal' OR c.scale < 2)
)
BEGIN
  SELECT @sql = 'ALTER TABLE dbo.timesheet_weeks DROP CONSTRAINT ' + QUOTENAME(dc.name)
  FROM sys.default_constraints dc
  JOIN sys.columns c ON c.object_id = dc.parent_object_id AND c.column_id = dc.parent_column_id
  WHERE dc.parent_object_id = OBJECT_ID('dbo.timesheet_weeks') AND c.name = 'total_hours';
  IF @sql IS NOT NULL EXEC sp_executesql @sql;

  ALTER TABLE dbo.timesheet_weeks ALTER COLUMN total_hours DECIMAL(6,2) NOT NULL;
  ALTER TABLE dbo.timesheet_weeks ADD CONSTRAINT DF_tsw_total_hours DEFAULT (0) FOR total_hours;
END

SELECT
  (SELECT t.name + '(' + CAST(c.precision AS VARCHAR) + ',' + CAST(c.scale AS VARCHAR) + ')'
   FROM sys.columns c JOIN sys.types t ON t.user_type_id = c.user_type_id
   WHERE c.object_id = OBJECT_ID('dbo.timesheet_entries') AND c.name = 'hours') AS entries_hours_type,
  (SELECT t.name + '(' + CAST(c.precision AS VARCHAR) + ',' + CAST(c.scale AS VARCHAR) + ')'
   FROM sys.columns c JOIN sys.types t ON t.user_type_id = c.user_type_id
   WHERE c.object_id = OBJECT_ID('dbo.timesheet_weeks') AND c.name = 'total_hours') AS weeks_total_hours_type,
  CASE WHEN EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_timesheet_entries_hours_v2') THEN 1 ELSE 0 END AS hours_check_v2_present;
