import sequelize from './database';
import { childLogger } from '../utils/logger';
import User from './models/User';
import Project from './models/Project';
import Sprint from './models/Sprint';
import Room from './models/Room';
import ReferenceScore from './models/ReferenceScore';
import UserAISettings from './models/UserAISettings';
import WorkItemAIEstimate from './models/WorkItemAIEstimate';
import WorkItemScoreRecord from './models/WorkItemScoreRecord';
import RetroSession from './models/RetroSession';
import RetroItem from './models/RetroItem';
import RetroAction from './models/RetroAction';
import RetroVote from './models/RetroVote';
import PasswordResetCode from './models/PasswordResetCode';
import AnalysisSession from './models/AnalysisSession';
import AnalysisMessage from './models/AnalysisMessage';

// Define associations
Project.hasMany(Sprint, { foreignKey: 'project_id', onDelete: 'CASCADE' });
Sprint.belongsTo(Project, { foreignKey: 'project_id' });

Project.hasMany(Room, { foreignKey: 'project_id', onDelete: 'CASCADE' });
Room.belongsTo(Project, { foreignKey: 'project_id' });

Sprint.hasMany(Room, { foreignKey: 'sprint_id', as: 'rooms', onDelete: 'CASCADE' });
Room.belongsTo(Sprint, { foreignKey: 'sprint_id', as: 'sprint' });

Project.hasMany(ReferenceScore, { foreignKey: 'project_id', onDelete: 'CASCADE' });
ReferenceScore.belongsTo(Project, { foreignKey: 'project_id' });

User.hasOne(UserAISettings, { foreignKey: 'user_id', onDelete: 'CASCADE' });
UserAISettings.belongsTo(User, { foreignKey: 'user_id' });

Project.hasMany(WorkItemAIEstimate, { foreignKey: 'project_id', onDelete: 'CASCADE' });
WorkItemAIEstimate.belongsTo(Project, { foreignKey: 'project_id' });

Project.hasMany(WorkItemScoreRecord, { foreignKey: 'project_id', onDelete: 'CASCADE' });
WorkItemScoreRecord.belongsTo(Project, { foreignKey: 'project_id' });

// Retro associations
User.hasMany(RetroSession, { foreignKey: 'created_by', onDelete: 'CASCADE' });
RetroSession.belongsTo(User, { foreignKey: 'created_by' });

// Analysis agent associations
User.hasMany(AnalysisSession, { foreignKey: 'user_id', onDelete: 'CASCADE' });
AnalysisSession.belongsTo(User, { foreignKey: 'user_id' });
AnalysisSession.belongsTo(Project, { foreignKey: 'project_id' });
AnalysisSession.hasMany(AnalysisMessage, { foreignKey: 'session_id', onDelete: 'CASCADE' });
AnalysisMessage.belongsTo(AnalysisSession, { foreignKey: 'session_id' });

const log = childLogger('db');

async function runMigrations(): Promise<void> {
  // Add columns that may be missing from existing DBs (safe, idempotent)
  const dialect = sequelize.getDialect();
  const migrations: Array<{ check: string; run: string }> = [
    {
      check: dialect === 'postgres'
        ? "SELECT column_name FROM information_schema.columns WHERE table_name='retro_sessions' AND column_name='project_id'"
        : "SELECT name FROM pragma_table_info('retro_sessions') WHERE name='project_id'",
      run: "ALTER TABLE retro_sessions ADD COLUMN project_id TEXT",
    },
    // Azure OpenAI columns on user_ai_settings
    {
      check: dialect === 'postgres'
        ? "SELECT column_name FROM information_schema.columns WHERE table_name='user_ai_settings' AND column_name='encrypted_endpoint'"
        : "SELECT name FROM pragma_table_info('user_ai_settings') WHERE name='encrypted_endpoint'",
      run: "ALTER TABLE user_ai_settings ADD COLUMN encrypted_endpoint TEXT",
    },
    {
      check: dialect === 'postgres'
        ? "SELECT column_name FROM information_schema.columns WHERE table_name='user_ai_settings' AND column_name='azure_organization'"
        : "SELECT name FROM pragma_table_info('user_ai_settings') WHERE name='azure_organization'",
      run: "ALTER TABLE user_ai_settings ADD COLUMN azure_organization TEXT",
    },
    {
      check: dialect === 'postgres'
        ? "SELECT column_name FROM information_schema.columns WHERE table_name='user_ai_settings' AND column_name='azure_api_version'"
        : "SELECT name FROM pragma_table_info('user_ai_settings') WHERE name='azure_api_version'",
      run: "ALTER TABLE user_ai_settings ADD COLUMN azure_api_version TEXT",
    },
    {
      check: dialect === 'postgres'
        ? "SELECT column_name FROM information_schema.columns WHERE table_name='user_ai_settings' AND column_name='azure_deployment_name'"
        : "SELECT name FROM pragma_table_info('user_ai_settings') WHERE name='azure_deployment_name'",
      run: "ALTER TABLE user_ai_settings ADD COLUMN azure_deployment_name TEXT",
    },
    // Retro format column
    {
      check: dialect === 'postgres'
        ? "SELECT column_name FROM information_schema.columns WHERE table_name='retro_sessions' AND column_name='format'"
        : "SELECT name FROM pragma_table_info('retro_sessions') WHERE name='format'",
      run: "ALTER TABLE retro_sessions ADD COLUMN format TEXT DEFAULT 'start-stop-continue'",
    },
  ];

  for (const m of migrations) {
    const [rows] = await sequelize.query(m.check) as [Array<Record<string, unknown>>, unknown];
    if (rows.length === 0) {
      await sequelize.query(m.run);
    }
  }

  // Microsoft Entra sign-in and merged password accounts
  await addColumnIfMissing('users', 'entra_oid', 'TEXT');
  await addColumnIfMissing('users', 'merged_into', 'TEXT');
  // The user's Azure DevOps PAT
  await addColumnIfMissing('users', 'encrypted_pat', 'TEXT');
  // Project display label and the ADO team identity used to share metrics
  await addColumnIfMissing('projects', 'display_name', 'TEXT');
  await addColumnIfMissing('projects', 'ado_project_id', 'TEXT');
  await addColumnIfMissing('projects', 'ado_team_id', 'TEXT');
  // Work item snapshot on score records, so metrics survive ADO being unreachable
  await addColumnIfMissing('work_item_score_records', 'work_item_type', 'TEXT');
  await addColumnIfMissing('work_item_score_records', 'title', 'TEXT');
  // Team scores are recorded even when no AI estimate was made
  await makeScoreRecordAiScoreNullable();
}

async function columnExists(table: string, column: string): Promise<boolean> {
  const dialect = sequelize.getDialect();
  const [rows] = dialect === 'postgres'
    ? await sequelize.query(
        'SELECT column_name FROM information_schema.columns WHERE table_name = :table AND column_name = :column',
        { replacements: { table, column } },
      )
    : await sequelize.query(
        'SELECT name FROM pragma_table_info(:table) WHERE name = :column',
        { replacements: { table, column } },
      );
  return (rows as unknown[]).length > 0;
}

async function addColumnIfMissing(table: string, column: string, type: string): Promise<void> {
  if (await columnExists(table, column)) return;
  await sequelize.query(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  log.info('added column', { table, column });
}

/**
 * work_item_score_records.ai_score was NOT NULL, so team scores without an AI
 * estimate were never recorded. Postgres drops the constraint in place; SQLite
 * cannot, so the table is rebuilt with every row copied, in one transaction.
 */
async function makeScoreRecordAiScoreNullable(): Promise<void> {
  if (sequelize.getDialect() === 'postgres') {
    const [rows] = await sequelize.query(
      "SELECT is_nullable FROM information_schema.columns WHERE table_name = 'work_item_score_records' AND column_name = 'ai_score'",
    ) as [Array<{ is_nullable: string }>, unknown];
    if (rows[0]?.is_nullable === 'NO') {
      await sequelize.query('ALTER TABLE work_item_score_records ALTER COLUMN ai_score DROP NOT NULL');
      log.info('work_item_score_records.ai_score is now nullable');
    }
    return;
  }

  const [rows] = await sequelize.query(
    "SELECT \"notnull\" AS not_null FROM pragma_table_info('work_item_score_records') WHERE name = 'ai_score'",
  ) as [Array<{ not_null: number }>, unknown];
  if (!rows[0] || Number(rows[0].not_null) === 0) return;

  const columns = 'id, project_id, work_item_id, ai_score, user_avg_score, sprint_id, work_item_type, title, created_at, updated_at';
  await sequelize.transaction(async (transaction) => {
    const [[{ n: before }]] = await sequelize.query(
      'SELECT COUNT(*) AS n FROM work_item_score_records', { transaction },
    ) as [Array<{ n: number }>, unknown];
    await sequelize.query(`
      CREATE TABLE work_item_score_records_new (
        id TEXT PRIMARY KEY,
        project_id UUID NOT NULL REFERENCES projects (id) ON DELETE CASCADE ON UPDATE CASCADE,
        work_item_id INTEGER NOT NULL,
        ai_score REAL,
        user_avg_score REAL NOT NULL,
        sprint_id TEXT,
        work_item_type TEXT,
        title TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`, { transaction });
    await sequelize.query(
      `INSERT INTO work_item_score_records_new (${columns}) SELECT ${columns} FROM work_item_score_records`,
      { transaction },
    );
    const [[{ n: after }]] = await sequelize.query(
      'SELECT COUNT(*) AS n FROM work_item_score_records_new', { transaction },
    ) as [Array<{ n: number }>, unknown];
    if (Number(after) !== Number(before)) {
      throw new Error(`score record copy lost rows (${before} → ${after}); migration rolled back`);
    }
    await sequelize.query('DROP TABLE work_item_score_records', { transaction });
    await sequelize.query('ALTER TABLE work_item_score_records_new RENAME TO work_item_score_records', { transaction });
    await sequelize.query(
      'CREATE UNIQUE INDEX work_item_score_records_project_id_work_item_id ON work_item_score_records (project_id, work_item_id)',
      { transaction },
    );
    log.info('work_item_score_records rebuilt with nullable ai_score', { rows: Number(after) });
  });
}

export async function initSchema(): Promise<void> {
  // sync() only creates missing tables — never alters existing ones (safe for prod data)
  await sequelize.sync();
  await runMigrations();
  log.info('schema synced');
}

export { sequelize, User, Project, Sprint, Room, ReferenceScore, UserAISettings, WorkItemAIEstimate, WorkItemScoreRecord, RetroSession, RetroItem, RetroAction, RetroVote, PasswordResetCode, AnalysisSession, AnalysisMessage };
