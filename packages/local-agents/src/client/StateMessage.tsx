/** The centred text of a pane that has nothing to show: loading, empty, or failed. */
import { Button, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'

export function StateMessage({ title, hint, busy = false, alert = false, action, onAction }: {
  title: string
  hint?: string
  busy?: boolean
  alert?: boolean
  action?: string
  onAction?: () => void
}) {
  return (
    <div className="fla-state" role={alert ? 'alert' : 'status'}>
      {busy && <StateDot state="ongoing" size={18} />}
      <strong>{title}</strong>
      {hint && <p>{hint}</p>}
      {action && <Button variant="outline" size="sm" onClick={onAction}>{action}</Button>}
    </div>
  )
}
