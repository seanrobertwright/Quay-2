import { useCallback, useId, useRef, useState, type ReactNode } from "react";
import { ContextMenu, type ContextMenuItem, type MenuPoint } from "./ContextMenu.tsx";

interface MenuButtonProps {
  /** The menu's accessible name. */
  label: string;
  /** The button's name and tooltip, for one that shows only an icon. */
  name?: string;
  items: readonly ContextMenuItem[];
  className: string;
  children: ReactNode;
}

/** A button that opens a menu under itself, and closes it when pressed again. */
export const MenuButton = ({ label, name, items, className, children }: MenuButtonProps) => {
  const menuId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<MenuPoint | null>(null);
  const close = useCallback((refocus: boolean) => {
    setAt(null);
    if (refocus) button.current?.focus({ preventScroll: true });
  }, []);
  const toggle = () => {
    const box = button.current?.getBoundingClientRect();
    setAt(at === null && box ? { x: box.left, y: box.bottom } : null);
  };
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={name}
        title={name}
        aria-haspopup="menu"
        aria-expanded={at !== null}
        aria-controls={at !== null ? menuId : undefined}
        onClick={toggle}
        className={className}
      >
        {children}
      </button>
      {at && <ContextMenu label={label} id={menuId} items={items} at={at} onClose={close} anchorRef={button} />}
    </>
  );
};
