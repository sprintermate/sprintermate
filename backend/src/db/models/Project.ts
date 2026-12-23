import { Model, DataTypes } from 'sequelize';
import sequelize from '../database';

class Project extends Model {
  declare id: string;
  declare user_id: string;
  /** Azure DevOps project name, used in every ADO API call. Never a display label. */
  declare name: string;
  /** User-chosen label shown in the UI (e.g. "dev azure"); falls back to `name`. */
  declare display_name: string | null;
  declare organization: string;
  declare team: string | null;
  declare ado_url: string | null;
  declare encrypted_pat: string | null;
  /** ADO project and team GUIDs, resolved with this project's PAT; they identify the team across URL aliases. */
  declare ado_project_id: string | null;
  declare ado_team_id: string | null;
  declare created_at: string;
}

Project.init(
  {
    id: {
      type: DataTypes.UUID,
      primaryKey: true,
    },
    user_id: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    name: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    display_name: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    organization: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    team: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    ado_url: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    encrypted_pat: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    ado_project_id: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    ado_team_id: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    created_at: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
  },
  {
    sequelize,
    tableName: 'projects',
    timestamps: false,
  },
);

export default Project;
