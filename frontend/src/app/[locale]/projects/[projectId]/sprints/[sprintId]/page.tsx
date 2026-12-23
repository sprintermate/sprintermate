import { redirect } from 'next/navigation';

type Props = {
  params: Promise<{ locale: string; projectId: string; sprintId: string }>;
};

/** Sprint metrics moved into the project's estimation metrics page. */
export default async function SprintMetricsPage({ params }: Props) {
  const { locale, projectId } = await params;
  redirect(`/${locale}/projects/${projectId}/metrics`);
}
