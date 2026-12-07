import { ProgressWrap, ProgressTrack, ProgressFill, ProgressLabel } from '../styles/shared.styles';

// healthy: a project a superadmin marked healthy shows a green bar.
export default function ProgressBar({ value = 0, healthy = false }) {
  return (
    <ProgressWrap>
      <ProgressTrack>
        <ProgressFill value={value} healthy={healthy} />
      </ProgressTrack>
      <ProgressLabel>{value}%</ProgressLabel>
    </ProgressWrap>
  );
}
