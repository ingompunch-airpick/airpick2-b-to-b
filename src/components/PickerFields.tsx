import React, { useState } from 'react';
import CustomDatePickerModal from './CustomDatePickerModal';
import TimePickerModal from './TimePickerModal';

/**
 * 날짜·시간 칸은 손으로 입력하지 않고 눌러서 고른다 (2026-12-17).
 * 앱(안드로이드)은 원래 휴대폰 달력이 뜨지만, PC 웹은 글자를 지우고 칠 수 있어 칸이 비거나 틀린 값이 들어갔다.
 */

/** "2026-12-01" → "2026. 12. 01." (값이 아니면 그대로) */
export function formatPickedDate(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
  return m ? `${m[1]}. ${m[2]}. ${m[3]}.` : String(ymd || '');
}

type DateFieldProps = {
  value: string;
  onChange: (ymd: string) => void;
  className?: string;
  ariaLabel?: string;
  title?: string;
  minDate?: string;
  maxDate?: string;
  placeholder?: string;
  id?: string;
};

export function DatePickField({
  value,
  onChange,
  className,
  ariaLabel,
  title,
  minDate,
  maxDate,
  placeholder = '날짜 선택',
  id,
}: DateFieldProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" id={id} aria-label={ariaLabel} onClick={() => setOpen(true)} className={className}>
        {value ? formatPickedDate(value) : <span className="text-zinc-500">{placeholder}</span>}
      </button>
      <CustomDatePickerModal
        isOpen={open}
        onClose={() => setOpen(false)}
        initialValue={value}
        onSelect={onChange}
        title={title || ariaLabel || '날짜 선택'}
        minDate={minDate}
        maxDate={maxDate}
      />
    </>
  );
}

type TimeFieldProps = {
  value: string;
  onChange: (hhmm: string) => void;
  className?: string;
  ariaLabel?: string;
  title?: string;
  placeholder?: string;
};

export function TimePickField({ value, onChange, className, ariaLabel, title, placeholder = '시간 선택' }: TimeFieldProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" aria-label={ariaLabel} onClick={() => setOpen(true)} className={className}>
        {value ? value : <span className="text-zinc-500">{placeholder}</span>}
      </button>
      <TimePickerModal
        isOpen={open}
        onClose={() => setOpen(false)}
        initialValue={value}
        onSelect={onChange}
        title={title || ariaLabel || '시간 선택'}
      />
    </>
  );
}
