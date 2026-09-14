import React, { useState, useRef, useEffect } from 'react';
import { ChevronDown } from 'lucide-react';
import styles from './CustomSelect.module.css';

export interface SelectOption {
  value: string;
  label: string;
}

interface CustomSelectProps {
  options: SelectOption[];
  value: string;
  onChange: (val: string) => void;
  disabled?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

export default function CustomSelect({ options, value, onChange, disabled, className = '', style }: CustomSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const selectedOption = options.find(o => o.value === value) || options[0];

  return (
    <div 
      className={`${styles.container} ${className}`} 
      ref={containerRef} 
      style={{ 
        opacity: disabled ? 0.5 : 1, 
        pointerEvents: disabled ? 'none' : 'auto',
        ...style 
      }}
    >
      <div className={styles.trigger} onClick={() => setIsOpen(!isOpen)}>
        <span className={styles.label}>{selectedOption?.label}</span>
        <ChevronDown size={16} className={styles.icon} style={{ transform: isOpen ? 'rotate(180deg)' : 'none' }} />
      </div>
      {isOpen && (
        <div className={styles.dropdown}>
          {options.map(opt => (
            <div 
              key={opt.value} 
              className={`${styles.option} ${opt.value === value ? styles.selected : ''}`}
              onClick={() => {
                onChange(opt.value);
                setIsOpen(false);
              }}
            >
              {opt.label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
