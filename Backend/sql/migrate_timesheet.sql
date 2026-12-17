/* ============================================================================
   Migration: Weekly Internal Team Timesheet module (in-app + public form).

   Two new tables:
     - dbo.timesheet_weeks   — one row per employee per week (header: who,
       department, week range, draft/submitted status, denormalized total
       hours for fast dashboard aggregation, and a `source` flag — see below).
     - dbo.timesheet_entries — one row per day/project/task entry under a
       week (multiple entries per day allowed, e.g. two projects same day).

   Reuses the existing dept_master and pm_projects tables for the Department
   and Project dropdowns — no new master data tables.

   Two ways to submit a week, both feeding the same tables:
     - In-app (logged in): tied to the account via user_id (auth_users),
       which is what "my drafts / my history" and the one-submission-per-
       week de-duplication rely on. source = 'app'.
     - Public, no-login form (/timesheet-form): "Employee Name" is free
       text per the spec and there's no account to tie to or to save a
       draft against, so user_id is NULL and the row lands straight in as
       'submitted'. source = 'public'.
   user_id is nullable for that reason. The de-duplication index is
   FILTERED to WHERE user_id IS NOT NULL — SQL Server's plain UNIQUE
   constraint enforcement treats NULL as equal to NULL (unlike a WHERE
   clause), so a *non*-filtered unique index on (user_id, week_start_date)
   would wrongly reject a second anonymous submitter's week just because an
   earlier anonymous submission already used that same week.

   Only ADDS new tables — no existing table/column touched. Safe to re-run
   (idempotent).
   ============================================================================ */
SET QUOTED_IDENTIFIER ON; -- required for the filtered index below (error 1934 otherwise)
SET ANSI_NULLS ON;
SET NOCOUNT ON;
BEGIN TRAN;

IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'timesheet_weeks')
BEGIN
  CREATE TABLE dbo.timesheet_weeks (
    timesheet_id    INT IDENTITY(1,1) NOT NULL,
    user_id         UNIQUEIDENTIFIER NULL,
    employee_name   NVARCHAR(150) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    dept_id         INT NOT NULL,
    week_start_date DATE NOT NULL,
    week_end_date   DATE NOT NULL,
    status          VARCHAR(20) COLLATE SQL_Latin1_General_CP1_CI_AS DEFAULT 'draft' NOT NULL,
    total_hours     DECIMAL(6,1) DEFAULT 0 NOT NULL,
    submitted_at    DATETIMEOFFSET NULL,
    source          VARCHAR(10) COLLATE SQL_Latin1_General_CP1_CI_AS DEFAULT 'app' NOT NULL,
    created_at      DATETIMEOFFSET NOT NULL CONSTRAINT DF_tsw_created  DEFAULT (SYSDATETIMEOFFSET()),
    modified_at     DATETIMEOFFSET NOT NULL CONSTRAINT DF_tsw_modified DEFAULT (SYSDATETIMEOFFSET()),
    CONSTRAINT PK_timesheet_weeks PRIMARY KEY (timesheet_id),
    CONSTRAINT FK_tsw_user FOREIGN KEY (user_id) REFERENCES dbo.auth_users(user_id),
    CONSTRAINT FK_tsw_dept FOREIGN KEY (dept_id) REFERENCES dbo.dept_master(dept_id)
  );
END

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_timesheet_weeks_status')
ALTER TABLE dbo.timesheet_weeks WITH NOCHECK ADD CONSTRAINT CK_timesheet_weeks_status
  CHECK (status IN ('draft','submitted'));

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_timesheet_weeks_source')
ALTER TABLE dbo.timesheet_weeks WITH NOCHECK ADD CONSTRAINT CK_timesheet_weeks_source
  CHECK (source IN ('app','public'));

IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'timesheet_entries')
BEGIN
  CREATE TABLE dbo.timesheet_entries (
    entry_id          INT IDENTITY(1,1) NOT NULL,
    timesheet_id      INT NOT NULL,
    entry_date        DATE NOT NULL,
    project_id        INT NOT NULL,
    task_description  NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NOT NULL,
    hours             TINYINT NOT NULL,
    remarks           NVARCHAR(500) COLLATE SQL_Latin1_General_CP1_CI_AS NULL,
    created_at        DATETIMEOFFSET NOT NULL CONSTRAINT DF_tse_created DEFAULT (SYSDATETIMEOFFSET()),
    CONSTRAINT PK_timesheet_entries PRIMARY KEY (entry_id),
    CONSTRAINT FK_tse_timesheet FOREIGN KEY (timesheet_id) REFERENCES dbo.timesheet_weeks(timesheet_id) ON DELETE CASCADE,
    CONSTRAINT FK_tse_project   FOREIGN KEY (project_id)   REFERENCES dbo.pm_projects(project_id)
  );
END

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_timesheet_entries_hours')
ALTER TABLE dbo.timesheet_entries WITH NOCHECK ADD CONSTRAINT CK_timesheet_entries_hours
  CHECK (hours BETWEEN 1 AND 8);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_tse_timesheet_id')
CREATE INDEX IX_tse_timesheet_id ON dbo.timesheet_entries(timesheet_id);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_tsw_dept_week')
CREATE INDEX IX_tsw_dept_week ON dbo.timesheet_weeks(dept_id, week_start_date);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_tse_project')
CREATE INDEX IX_tse_project ON dbo.timesheet_entries(project_id);

COMMIT TRAN;
GO

-- Filtered unique index, not a plain UNIQUE constraint — see the file
-- header for why. Its own batch: a filtered index can't be created in the
-- same batch as the table/column DDL above (error 1934).
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UQ_timesheet_weeks_user_week' AND object_id = OBJECT_ID('dbo.timesheet_weeks'))
CREATE UNIQUE INDEX UQ_timesheet_weeks_user_week ON dbo.timesheet_weeks(user_id, week_start_date) WHERE user_id IS NOT NULL;
GO

SELECT
  CASE WHEN EXISTS (SELECT 1 FROM sys.tables WHERE name = 'timesheet_weeks')   THEN 1 ELSE 0 END AS timesheet_weeks_present,
  CASE WHEN EXISTS (SELECT 1 FROM sys.tables WHERE name = 'timesheet_entries') THEN 1 ELSE 0 END AS timesheet_entries_present,
  CASE WHEN EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UQ_timesheet_weeks_user_week') THEN 1 ELSE 0 END AS filtered_unique_index_present;
