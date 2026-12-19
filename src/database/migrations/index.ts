import type { Migration } from "kysely/migration";
import * as m20260831_01_init_schema from "./20260831_01_init_schema";
import * as m20260905_02_better_auth_schema from "./20260905_02_better_auth_schema";
import * as m20261108_03_player_stats from "./20261108_03_player_stats";
import * as m20261108_04_home_world from "./20261108_04_home_world";
import * as m20261108_05_quest_data from "./20261108_05_quest_data";
import * as m20261212_06_social from "./20261212_06_social";
import * as m20261219_07_legacy_systems from "./20261219_07_legacy_systems";

/**
 * Static registry of all migrations bundled with the application.
 */
export const migrations: Record<string, Migration> = {
  "20260831_01_init_schema": m20260831_01_init_schema,
  "20260905_02_better_auth_schema": m20260905_02_better_auth_schema,
  "20261108_03_player_stats": m20261108_03_player_stats,
  "20261108_04_home_world": m20261108_04_home_world,
  "20261108_05_quest_data": m20261108_05_quest_data,
  "20261212_06_social": m20261212_06_social,
  "20261219_07_legacy_systems": m20261219_07_legacy_systems,
};
