import { Button } from "@multica/ui/components/ui/button";
import { PageLoading } from "@multica/views/common/page-loading";
import { useT } from "@multica/views/i18n";

export function DesktopSettingsReadFeedback({ label, failed, retry }: {
  label: string;
  failed: boolean;
  retry: () => void;
}) {
  const { t } = useT("settings");
  if (!failed) return <PageLoading desktop />;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 p-4 text-body">
      <p className="min-w-0 flex-1 basis-48">{t(($) => $.integrations.load_failed, { provider: label })}</p>
      <Button variant="outline" size="sm" onClick={retry}>{t(($) => $.query_feedback.retry)}</Button>
    </div>
  );
}
