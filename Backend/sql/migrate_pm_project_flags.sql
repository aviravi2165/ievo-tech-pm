/* ============================================================================
   Migration: project display flags set by a superadmin.

   pm_projects.is_hidden  — 1 = the project is left out of every project list and dashboard
                            (it is NOT deleted: members can still open it by link and an
                            admin can unhide it from the project list's manage mode).
   pm_projects.is_healthy — 1 = the project is shown as healthy: no overdue badge, no delay
                            days, no red, a green progress bar. Only the DISPLAY changes —
                            tasks, dates and real progress are untouched.

   Idempotent — safe to run more than once. The app keeps working (flags just do nothing)
   until this has been run.
   ============================================================================ */
SET NOCOUNT ON;
SET QUOTED_IDENTIFIER ON;

IF COL_LENGTH('dbo.pm_projects', 'is_hidden') IS NULL
    ALTER TABLE dbo.pm_projects ADD is_hidden bit NOT NULL CONSTRAINT DF_pm_projects_is_hidden DEFAULT 0;
GO

IF COL_LENGTH('dbo.pm_projects', 'is_healthy') IS NULL
    ALTER TABLE dbo.pm_projects ADD is_healthy bit NOT NULL CONSTRAINT DF_pm_projects_is_healthy DEFAULT 0;
GO

-- Verify
SELECT
  (SELECT COUNT(*) FROM sys.columns WHERE object_id = OBJECT_ID('dbo.pm_projects') AND name = 'is_hidden')  AS is_hidden_present,
  (SELECT COUNT(*) FROM sys.columns WHERE object_id = OBJECT_ID('dbo.pm_projects') AND name = 'is_healthy') AS is_healthy_present;
