import { Model, DataTypes } from 'sequelize';
import sequelize from '../database';

class User extends Model {
  declare id: string;
  declare email: string;
  declare password_hash: string;
  declare display_name: string;
  /** Microsoft Entra object id (oid claim) of a user who signs in with Microsoft. */
  declare entra_oid: string | null;
  /** Set on a password account whose data was moved to another user; it can no longer sign in. */
  declare merged_into: string | null;
  /** The user's Azure DevOps PAT (encrypted); copied to each of the user's projects. */
  declare encrypted_pat: string | null;
  declare created_at: string;
}

User.init(
  {
    id: {
      type: DataTypes.UUID,
      primaryKey: true,
    },
    email: {
      type: DataTypes.TEXT,
      allowNull: false,
      unique: true,
    },
    password_hash: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    display_name: {
      type: DataTypes.TEXT,
      allowNull: false,
    },
    entra_oid: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    merged_into: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    encrypted_pat: {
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
    tableName: 'users',
    timestamps: false,
  },
);

export default User;
