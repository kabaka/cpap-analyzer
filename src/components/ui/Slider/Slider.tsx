import * as SliderPrimitive from '@radix-ui/react-slider';
import { useId } from 'react';
import styles from './Slider.module.css';

interface SliderProps {
  label?: string;
  min?: number;
  max?: number;
  step?: number;
  value?: number[];
  onValueChange?: (value: number[]) => void;
  disabled?: boolean;
  /** Accessible name for each thumb, in the same order as `value`. */
  thumbLabels?: readonly string[];
}

export function Slider({
  label,
  min = 0,
  max = 100,
  step = 1,
  value,
  onValueChange,
  disabled,
  thumbLabels,
}: SliderProps) {
  const id = useId();
  // Radix needs one thumb per value: keyboard changes apply to the focused thumb.
  const thumbCount = Math.max(value?.length ?? 1, 1);

  return (
    <div className={styles.wrapper}>
      {label && (
        <label htmlFor={id} className={styles.label}>
          {label}
        </label>
      )}
      <SliderPrimitive.Root
        id={id}
        className={styles.root}
        min={min}
        max={max}
        step={step}
        value={value}
        onValueChange={onValueChange}
        disabled={disabled}
      >
        <SliderPrimitive.Track className={styles.track}>
          <SliderPrimitive.Range className={styles.range} />
        </SliderPrimitive.Track>
        {Array.from({ length: thumbCount }, (_, index) => (
          <SliderPrimitive.Thumb
            key={index}
            className={styles.thumb}
            aria-label={thumbLabels?.[index]}
          />
        ))}
      </SliderPrimitive.Root>
    </div>
  );
}
