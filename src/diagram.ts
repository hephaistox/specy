type Point = {
  x: number;
  y: number;
};

type Size = {
  width: number;
  height: number;
};

export type PositionedNode = {
  position: Point;
  size: Size;
};

export type ClockHour = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
export type ClockPositionLabel = `${ClockHour} o'clock`;

export type RelativeClockPosition = {
  hour: ClockHour;
  label: ClockPositionLabel;
  /**
   * Angle in degrees where 0deg is 3 o'clock and values increase counter-clockwise.
   */
  angle: number;
  /**
   * Straight-line distance between the closest edges of both nodes.
   * Returns 0 when nodes overlap or touch.
   */
  gap: number;
  /**
   * Raw vector between the node centers.
   */
  vector: Point;
};

const clockHours: ClockHour[] = [3, 2, 1, 12, 11, 10, 9, 8, 7, 6, 5, 4];
const CLOCK_POSITIONS: ClockPositionLabel[] = clockHours.map(
  (hour) => `${hour} o'clock` as ClockPositionLabel,
);

const getNodeCenter = (node: PositionedNode): Point => ({
  x: node.position.x + node.size.width / 2,
  y: node.position.y + node.size.height / 2,
});

/**
 * Returns the relative clock position of a target node compared to a source node.
 */
export const getRelativeClockPosition = (
  source: PositionedNode,
  target: PositionedNode,
): RelativeClockPosition => {
  const sourceCenter = getNodeCenter(source);
  const targetCenter = getNodeCenter(target);
  const dx = targetCenter.x - sourceCenter.x;
  const dy = targetCenter.y - sourceCenter.y;
  const epsilon = 0.0001;
  const isSameCenter = Math.abs(dx) < epsilon && Math.abs(dy) < epsilon;

  const angle = isSameCenter ? 0 : ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
  const sectorIndex = isSameCenter ? 0 : Math.floor(((angle + 15) % 360) / 30);
  const hour = clockHours[sectorIndex] ?? 3;
  const label = CLOCK_POSITIONS[sectorIndex] ?? '3 o\'clock';

  const horizontalGap = Math.max(0, Math.abs(dx) - (source.size.width + target.size.width) / 2);
  const verticalGap = Math.max(0, Math.abs(dy) - (source.size.height + target.size.height) / 2);

  return {
    hour,
    label,
    angle,
    gap: Math.hypot(horizontalGap, verticalGap),
    vector: { x: dx, y: dy },
  };
};
