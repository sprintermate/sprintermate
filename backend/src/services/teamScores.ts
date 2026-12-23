import { randomUUID } from 'crypto';
import { WorkItemScoreRecord, WorkItemAIEstimate } from '../db/schema';

export interface TeamScoreInput {
  projectId: string;
  sprintId: string | null;
  workItemId: number;
  /** The team's final story points, as written to Azure DevOps. */
  storyPoints: number;
  /** The AI estimate shown in the room, if any. */
  aiScore: number | null | undefined;
  workItemType?: string | null;
  title?: string | null;
}

/**
 * Records the team's score for a work item, with or without an AI estimate.
 *
 * Without an AI score from the room, the project's stored AI estimate for the
 * item is used, then the score the record already had. Re-scoring the same
 * item updates its single row, so one item is never counted twice.
 */
export async function recordTeamScore(input: TeamScoreInput): Promise<void> {
  const { projectId, sprintId, workItemId, storyPoints } = input;
  const now = new Date().toISOString();

  let aiScore = input.aiScore != null && Number.isFinite(input.aiScore) ? Number(input.aiScore) : null;
  if (aiScore == null) {
    const saved = await WorkItemAIEstimate.findOne({ where: { project_id: projectId, work_item_id: workItemId } });
    const sp = saved?.get('story_point') as number | undefined;
    if (sp != null && Number.isFinite(sp)) aiScore = sp;
  }

  const existing = await WorkItemScoreRecord.findOne({ where: { project_id: projectId, work_item_id: workItemId } });
  if (existing) {
    const e = existing.get({ plain: true }) as any;
    await existing.update({
      ai_score: aiScore ?? e.ai_score,
      user_avg_score: storyPoints,
      sprint_id: sprintId ?? e.sprint_id,
      work_item_type: input.workItemType ?? e.work_item_type,
      title: input.title ?? e.title,
      updated_at: now,
    });
    return;
  }

  await WorkItemScoreRecord.create({
    id: randomUUID(),
    project_id: projectId,
    work_item_id: workItemId,
    ai_score: aiScore,
    user_avg_score: storyPoints,
    sprint_id: sprintId,
    work_item_type: input.workItemType ?? null,
    title: input.title ?? null,
    created_at: now,
    updated_at: now,
  });
}
