CREATE TABLE IF NOT EXISTS utilisateurs (
  id CHAR(36) PRIMARY KEY, nom VARCHAR(100) NOT NULL, email VARCHAR(190) NOT NULL UNIQUE,
  mot_de_passe_hash VARCHAR(255) NOT NULL, role ENUM('observateur','operateur','administrateur') NOT NULL,
  etat ENUM('actif','desactive') NOT NULL DEFAULT 'actif', tentatives_echec TINYINT NOT NULL DEFAULT 0,
  verrouille_jusqua DATETIME NULL, token_version INT NOT NULL DEFAULT 1,
  doit_changer_mot_de_passe BOOLEAN NOT NULL DEFAULT FALSE, derniere_connexion DATETIME NULL,
  cree_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), modifie_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS hotes (
  id CHAR(36) PRIMARY KEY, nom VARCHAR(100) NOT NULL UNIQUE, adresse VARCHAR(190) NOT NULL, port_agent INT NOT NULL,
  mode ENUM('simule','reel') NOT NULL, etat ENUM('en_ligne','hors_ligne','inconnu') NOT NULL DEFAULT 'inconnu',
  derniere_vue DATETIME NULL, supprime_le DATETIME NULL, cree_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  modifie_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), version INT NOT NULL DEFAULT 1
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS switches (
  id CHAR(36) PRIMARY KEY, hote_id CHAR(36) NOT NULL, nom VARCHAR(15) NOT NULL, dpid CHAR(16) NOT NULL UNIQUE,
  controleur VARCHAR(190) NULL, etat ENUM('actif','en_panne','deconnecte') NOT NULL DEFAULT 'deconnecte',
  statut_sync ENUM('a_appliquer','applique','ecart','erreur') NOT NULL DEFAULT 'a_appliquer', ui_position JSON NULL,
  supprime_le DATETIME NULL, cree_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), modifie_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1, UNIQUE KEY uq_switch_host_name(hote_id,nom), KEY ix_switch_host(hote_id),
  CONSTRAINT fk_switch_host FOREIGN KEY(hote_id) REFERENCES hotes(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS machines (
  id CHAR(36) PRIMARY KEY, hote_id CHAR(36) NOT NULL, switch_id CHAR(36) NULL, nom VARCHAR(31) NOT NULL,
  etat ENUM('creee','demarree','arretee','erreur') NOT NULL DEFAULT 'creee', vcpu TINYINT NOT NULL,
  memoire_mo INT NOT NULL, disque_go INT NOT NULL, image VARCHAR(100) NOT NULL, adresse_mac CHAR(17) NOT NULL UNIQUE,
  adresse_ip VARCHAR(15) NULL, port_ovs VARCHAR(15) NULL, statut_sync ENUM('a_appliquer','applique','ecart','erreur') NOT NULL DEFAULT 'a_appliquer',
  ui_position JSON NULL, supprime_le DATETIME NULL, cree_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), modifie_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  version INT NOT NULL DEFAULT 1, UNIQUE KEY uq_machine_host_name(hote_id,nom), KEY ix_machine_host(hote_id), KEY ix_machine_switch(switch_id),
  CONSTRAINT fk_machine_host FOREIGN KEY(hote_id) REFERENCES hotes(id), CONSTRAINT fk_machine_switch FOREIGN KEY(switch_id) REFERENCES switches(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS liens (
  id CHAR(36) PRIMARY KEY, type ENUM('switch_switch','machine_switch') NOT NULL,
  extremite_a_type ENUM('switch','machine') NOT NULL, extremite_a_id CHAR(36) NOT NULL,
  extremite_b_type ENUM('switch','machine') NOT NULL, extremite_b_id CHAR(36) NOT NULL,
  etat ENUM('actif','en_panne') NOT NULL DEFAULT 'actif', debit_max_mbps INT NULL,
  statut_sync ENUM('a_appliquer','applique','ecart','erreur') NOT NULL DEFAULT 'a_appliquer',
  supprime_le DATETIME NULL, cree_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), modifie_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), version INT NOT NULL DEFAULT 1,
  KEY ix_link_a(extremite_a_id), KEY ix_link_b(extremite_b_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS modeles_politiques (
  id CHAR(36) PRIMARY KEY, code VARCHAR(40) NOT NULL UNIQUE, nom VARCHAR(100) NOT NULL, description TEXT NOT NULL,
  schema_parametres JSON NOT NULL, actif BOOLEAN NOT NULL DEFAULT TRUE,
  cree_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), modifie_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), version INT NOT NULL DEFAULT 1
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS regles_flux (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, switch_id CHAR(36) NOT NULL, nom VARCHAR(100) NOT NULL,
  priorite SMALLINT UNSIGNED NOT NULL, table_id TINYINT UNSIGNED NOT NULL DEFAULT 0, criteres JSON NOT NULL, actions JSON NOT NULL,
  source ENUM('manuelle','modele') NOT NULL, modele_id CHAR(36) NULL, instance_politique_id CHAR(36) NULL,
  etat ENUM('brouillon','applique','desynchronise','supprime') NOT NULL DEFAULT 'brouillon',
  statut_sync ENUM('a_appliquer','applique','ecart','erreur') NOT NULL DEFAULT 'a_appliquer', cree_par CHAR(36) NOT NULL,
  cree_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), modifie_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), version INT NOT NULL DEFAULT 1,
  KEY ix_flow_switch_state(switch_id,etat), CONSTRAINT fk_flow_switch FOREIGN KEY(switch_id) REFERENCES switches(id),
  CONSTRAINT fk_flow_model FOREIGN KEY(modele_id) REFERENCES modeles_politiques(id), CONSTRAINT fk_flow_author FOREIGN KEY(cree_par) REFERENCES utilisateurs(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS operations (
  id CHAR(36) PRIMARY KEY, type ENUM('creer_hote','supprimer_hote','creer_switch','supprimer_switch','creer_machine','modifier_machine','supprimer_machine','demarrer_machine','arreter_machine','creer_lien','supprimer_lien','appliquer_regle','supprimer_regle','appliquer_modele','retirer_modele','annuler','reconcilier') NOT NULL,
  cible_type VARCHAR(40) NOT NULL, cible_id CHAR(36) NOT NULL, parametres JSON NOT NULL, etat_precedent JSON NULL, etapes JSON NOT NULL,
  statut ENUM('en_attente','validation','application','verification','appliquee','refusee','retour_arriere','annulee','echec') NOT NULL,
  erreur JSON NULL, auteur_id CHAR(36) NOT NULL, operation_parente_id CHAR(36) NULL, annulee_par_id CHAR(36) NULL,
  cle_idempotence VARCHAR(80) NULL, debut DATETIME(3) NOT NULL, fin DATETIME(3) NULL, duree_ms INT NULL,
  cree_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), modifie_le DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), version INT NOT NULL DEFAULT 1,
  UNIQUE KEY uq_operation_idempotence(auteur_id,cle_idempotence), KEY ix_operation_status_start(statut,debut), KEY ix_operation_target(cible_type,cible_id),
  CONSTRAINT fk_operation_author FOREIGN KEY(auteur_id) REFERENCES utilisateurs(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS journal_audit (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY, horodatage DATETIME(3) NOT NULL, auteur_id CHAR(36) NULL,
  auteur_email VARCHAR(190) NOT NULL, action VARCHAR(80) NOT NULL, cible_type VARCHAR(40) NOT NULL, cible_id VARCHAR(40) NOT NULL,
  avant JSON NULL, apres JSON NULL, resultat ENUM('succes','echec','refus') NOT NULL, operation_id CHAR(36) NULL,
  ip VARCHAR(45) NOT NULL, user_agent VARCHAR(255) NOT NULL, hash_precedent CHAR(64) NOT NULL, hash CHAR(64) NOT NULL,
  KEY ix_audit_time(horodatage), KEY ix_audit_action(action), KEY ix_audit_author(auteur_id), KEY ix_audit_target(cible_type,cible_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

DELIMITER //
CREATE TRIGGER journal_audit_no_update BEFORE UPDATE ON journal_audit FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='journal_audit is append-only'; END//
CREATE TRIGGER journal_audit_no_delete BEFORE DELETE ON journal_audit FOR EACH ROW
BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='journal_audit is append-only'; END//
DELIMITER ;

INSERT IGNORE INTO hotes (id, nom, adresse, port_agent, mode, etat) VALUES ('30000000-0000-4000-8000-000000000001','hote-sim-01','simulator',8443,'simule','en_ligne');
