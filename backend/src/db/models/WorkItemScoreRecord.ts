import { Model, DataTypes } from 'sequelize';
import sequelize from '../database';

/**
 * The story points a team settled on for a work item in a poker room, with the
 * AI estimate when one existed. `user_avg_score` is the team's final score (the
 * value written to Azure DevOps). One row per (project_id, work_item_id); the
 * metrics page merges the rows of every project that points at the same ADO team.
 */
class WorkItemScoreRecord extends Model {
  declare id: string;
  declare project_id: string;
  declare work_item_id: number;
  declare ai_score: number | null;
  declare user_avg_score: number;
  declare sprint_id: string | null;
  /** ADO work item type and title when the score was saved, used when ADO cannot be reached. */
  declare work_item_type: string | null;
  declare title: string | null;
  declare created_at: string;
  declare updated_at: string;
}

WorkItemScoreRecord.init(
  {
    id: {
      type: DataTypes.TEXT,
      primaryKey: true,
    },
    project_id: {
      type: DataTypes.UUID,
      allowNull: false,
    },
    work_item_id: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    ai_score: {
      type: DataTypes.REAL,
      allowNull: true,
    },
    user_avg_score: {
      type: DataTypes.REAL,
      allowNull: false,
    },
    sprint_id: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    work_item_type: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    title: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    created_at: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    updated_at: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
  },
  {
    sequelize,
    tableName: 'work_item_score_records',
    timestamps: false,
    indexes: [
      { unique: true, fields: ['project_id', 'work_item_id'] },
    ],
  },
);

export default WorkItemScoreRecord;
