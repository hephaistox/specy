import { createContext, useContext } from 'react';
import type { Highlight } from '../utils/highlight';

export type HighlightContextValue = {
  highlight: Highlight;
  setHighlight: (_highlight: Highlight) => void;
  clearHighlight: () => void;
};

export const HighlightContext = createContext<HighlightContextValue>({
  highlight: null,
  setHighlight: () => {},
  clearHighlight: () => {},
});

export function useHighlight(): HighlightContextValue {
  return useContext(HighlightContext);
}
