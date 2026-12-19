/* ============================================================================
   Migration: Leave / Holiday entries + exactly-8-hours-a-day rule.

   Leadership feedback: every day in the week must account for exactly 8
   hours before a week can be submitted, and there must be a way to mark a
   day as Half Day Leave / Full Day Leave / Holiday instead of real project
   work.

   Leave entries are modeled as their own entry_type on timesheet_entries —
   NOT as fake rows in pm_projects — so they never pollute the real Project
   Master (budgets, project-wise reports, the hidden-projects list, etc.):

     entry_type  'work' (default, unchanged) | 'leave'
     leave_type  NULL for 'work'; 'full_day' | 'half_day' | 'holiday' for 'leave'
     project_id  now NULLABLE — required for 'work', always NULL for 'leave'

   hours for a 'leave' row is fixed server-side from leave_type (full_day/
   holiday = 8, half_day = 4) — never trusted from the client.

   Only ADDS columns/constraints to the existing timesheet_entries table —
   no data touched, no table dropped. Safe to re-run (idempotent).
   ============================================================================ */
SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;
SET ANSI_NULLS ON;
BEGIN TRAN;

IF COL_LENGTH('dbo.timesheet_entries', 'entry_type') IS NULL
  ALTER TABLE dbo.timesheet_entries ADD entry_type VARCHAR(10) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL
    CONSTRAINT DF_tse_entry_type DEFAULT ('work');

IF COL_LENGTH('dbo.timesheet_entries', 'leave_type') IS NULL
  ALTER TABLE dbo.timesheet_entries ADD leave_type VARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS NULL;

COMMIT TRAN;
GO

-- project_id must become nullable (leave rows have no project) — its own
-- batch, after the columns above exist.
IF EXISTS (
  SELECT 1 FROM sys.columns
  WHERE object_id = OBJECT_ID('dbo.timesheet_entries') AND name = 'project_id' AND is_nullable = 0
)
ALTER TABLE dbo.timesheet_entries ALTER COLUMN project_id INT NULL;
GO

BEGIN TRAN;

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_tse_entry_type')
ALTER TABLE dbo.timesheet_entries WITH NOCHECK ADD CONSTRAINT CK_tse_entry_type
  CHECK (entry_type IN ('work','leave'));

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_tse_leave_type')
ALTER TABLE dbo.timesheet_entries WITH NOCHECK ADD CONSTRAINT CK_tse_leave_type
  CHECK (leave_type IS NULL OR leave_type IN ('full_day','half_day','holiday'));

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_tse_type_consistency')
ALTER TABLE dbo.timesheet_entries WITH NOCHECK ADD CONSTRAINT CK_tse_type_consistency
  CHECK (
    (entry_type = 'work'  AND project_id IS NOT NULL AND leave_type IS NULL)
    OR
    (entry_type = 'leave' AND project_id IS NULL     AND leave_type IS NOT NULL)
  );

COMMIT TRAN;
GO

SELECT
  CASE WHEN COL_LENGTH('dbo.timesheet_entries','entry_type') IS NOT NULL THEN 1 ELSE 0 END AS entry_type_present,
  CASE WHEN COL_LENGTH('dbo.timesheet_entries','leave_type') IS NOT NULL THEN 1 ELSE 0 END AS leave_type_present,
  CASE WHEN EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('dbo.timesheet_entries') AND name = 'project_id' AND is_nullable = 1) THEN 1 ELSE 0 END AS project_id_nullable,
  CASE WHEN EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_tse_type_consistency') THEN 1 ELSE 0 END AS consistency_check_present;
