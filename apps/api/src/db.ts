import { randomUUID } from 'node:crypto';
import { DataTypes, Model, Sequelize } from 'sequelize';
import { config } from './config.js';

export const sequelize = new Sequelize(config.DB_NAME, config.DB_APP_USER, config.DB_APP_PASSWORD, {
  host: config.DB_HOST,
  port: config.DB_PORT,
  dialect: 'mysql',
  logging: false,
  timezone: '+00:00',
  dialectOptions: { allowPublicKeyRetrieval: config.DB_ALLOW_PUBLIC_KEY_RETRIEVAL === 'true' },
  define: { timestamps: true, createdAt: 'cree_le', updatedAt: 'modifie_le', underscored: true },
  pool: { max: 10, min: 0, acquire: 5000, idle: 10000 },
});

export class User extends Model {
  declare id: string;
  declare nom: string;
  declare email: string;
  declare motDePasseHash: string;
  declare role: 'observateur' | 'operateur' | 'administrateur';
  declare etat: 'actif' | 'desactive' | 'supprime';
  declare tentativesEchec: number;
  declare verrouilleJusqua: Date | null;
  declare tokenVersion: number;
  declare doitChangerMotDePasse: boolean;
  declare derniereConnexion: Date | null;
}
User.init(
  {
    id: { type: DataTypes.CHAR(36), primaryKey: true, defaultValue: () => randomUUID() },
    nom: { type: DataTypes.STRING(100), allowNull: false, field: 'nom' },
    email: { type: DataTypes.STRING(190), allowNull: false, unique: true, field: 'email' },
    motDePasseHash: { type: DataTypes.STRING(255), allowNull: false, field: 'mot_de_passe_hash' },
    role: {
      type: DataTypes.ENUM('observateur', 'operateur', 'administrateur'),
      allowNull: false,
      field: 'role',
    },
    etat: {
      type: DataTypes.ENUM('actif', 'desactive', 'supprime'),
      allowNull: false,
      defaultValue: 'actif',
      field: 'etat',
    },
    tentativesEchec: {
      type: DataTypes.TINYINT,
      allowNull: false,
      defaultValue: 0,
      field: 'tentatives_echec',
    },
    verrouilleJusqua: { type: DataTypes.DATE, allowNull: true, field: 'verrouille_jusqua' },
    tokenVersion: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 1,
      field: 'token_version',
    },
    doitChangerMotDePasse: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      field: 'doit_changer_mot_de_passe',
    },
    derniereConnexion: { type: DataTypes.DATE, allowNull: true, field: 'derniere_connexion' },
    version: { type: DataTypes.INTEGER, allowNull: false, defaultValue: 1 },
  },
  { sequelize, tableName: 'utilisateurs', version: 'version' },
);

export async function initializeDatabase(): Promise<void> {
  await sequelize.authenticate();
}
