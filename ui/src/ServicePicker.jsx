import { useRef, useState } from 'react';
import { covers, groupByBudget } from './services.js';

// The list opens in the page rather than floating over it, because Jira clips
// anything that overflows the widget's frame.
export function ServicePicker({ services, date, value, onChange, error, disabled }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [flipped, setFlipped] = useState(() => new Set()); // branches the person opened or closed themselves
  const button = useRef(null);
  const groups = open ? groupByBudget(services.filter((s) => covers(s, date)), query) : [];

  function search(text) {
    setQuery(text);
    setFlipped(new Set());
  }

  function close() {
    setOpen(false);
    search('');
    button.current.focus();
  }

  // Budgets start open and sections closed. A search opens everything, so no match is hidden.
  const branch = (key, openAtFirst) => ({
    open: (query.trim() !== '' || openAtFirst) !== flipped.has(key),
    onToggle: () =>
      setFlipped((old) => {
        const next = new Set(old);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
  });

  const leaf = (s) => (
    <li key={s.id}>
      <button
        type="button"
        className="option"
        aria-current={s.id === value?.id || undefined}
        onClick={() => (onChange(s), close())}
      >
        {s.name}
      </button>
    </li>
  );

  return (
    <div className="field">
      <span className="label" id="service-label">Service</span>
      <button
        type="button"
        ref={button}
        className="picker"
        disabled={disabled}
        aria-expanded={open}
        aria-labelledby="service-label service-value"
        aria-describedby="service-error"
        onClick={() => (open ? close() : setOpen(true))}
      >
        <span id="service-value">
          {value ? (
            <>
              <span className="service">{value.name}</span>
              <span className="budget">{value.budget.name}</span>
            </>
          ) : (
            <span className="placeholder">Choose a budget and service</span>
          )}
        </span>
        <span className="chevron" aria-hidden="true" />
      </button>
      {open && (
        <div className="menu" onKeyDown={(e) => e.key === 'Escape' && close()}>
          <input
            type="text"
            autoFocus
            placeholder="Search budgets and services"
            aria-label="Search budgets and services"
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
          />
          <div className="options tree">
            {groups.map((budget) => (
              <Branch key={budget.id} name={budget.name} className="root" {...branch(budget.id, true)}>
                {budget.services.map(leaf)}
                {budget.sections.map((section) => {
                  const holdsChoice = section.services.some((s) => s.id === value?.id);
                  return (
                    <li key={section.name}>
                      <Branch name={section.name} {...branch(`${budget.id}/${section.name}`, holdsChoice)}>
                        {section.services.map(leaf)}
                      </Branch>
                    </li>
                  );
                })}
              </Branch>
            ))}
            {!groups.length && (
              <p className="hint">
                {query ? 'No matching services. Try another search.' : 'You have no services to track time to on this date.'}
              </p>
            )}
          </div>
        </div>
      )}
      <p className="error" id="service-error" role="alert">{error}</p>
    </div>
  );
}

function Branch({ name, open, onToggle, className = '', children }) {
  return (
    <div className={`branch ${className}`}>
      <button type="button" className="toggle" aria-expanded={open} onClick={onToggle}>
        <span className="sign" aria-hidden="true" />
        {name}
      </button>
      {open && <ul>{children}</ul>}
    </div>
  );
}
