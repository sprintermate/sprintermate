import {
  sequelize, User, Project, Room, RetroSession, RetroItem, RetroVote, UserAISettings, AnalysisSession,
} from '../db/schema';
import { childLogger } from '../utils/logger';

const log = childLogger('accountMerge');

/** password_hash of an account that has no password (Microsoft only) or was merged away. */
export const NO_PASSWORD_HASH = '!no-password';
export const MERGED_PASSWORD_HASH = '!merged';

export interface MergeResult {
  projects: number;
  rooms: number;
  retros: number;
}

/**
 * Moves everything a password account owns to another user — projects (with
 * their PATs, scores and AI estimates), rooms, retros, analysis sessions and,
 * when the target has none, AI settings — then retires the old account: it
 * keeps its row (merged_into) but can no longer sign in.
 */
export async function mergeUserInto(fromUserId: string, toUserId: string): Promise<MergeResult> {
  if (fromUserId === toUserId) throw new Error('cannot merge an account into itself');

  return sequelize.transaction(async (transaction) => {
    const [projects] = await Project.update({ user_id: toUserId }, { where: { user_id: fromUserId }, transaction });
    const [rooms] = await Room.update({ moderator_id: toUserId }, { where: { moderator_id: fromUserId }, transaction });
    const [retros] = await RetroSession.update({ created_by: toUserId }, { where: { created_by: fromUserId }, transaction });
    await RetroItem.update({ author_id: toUserId }, { where: { author_id: fromUserId }, transaction });
    await RetroVote.update({ voter_id: toUserId }, { where: { voter_id: fromUserId }, transaction });
    await AnalysisSession.update({ user_id: toUserId }, { where: { user_id: fromUserId }, transaction });

    const targetSettings = await UserAISettings.findOne({ where: { user_id: toUserId }, transaction });
    if (!targetSettings) {
      await UserAISettings.update({ user_id: toUserId }, { where: { user_id: fromUserId }, transaction });
    }

    await User.update(
      { merged_into: toUserId, password_hash: MERGED_PASSWORD_HASH },
      { where: { id: fromUserId }, transaction },
    );

    log.info('merged account', { fromUserId, toUserId, projects, rooms, retros });
    return { projects, rooms, retros };
  });
}
