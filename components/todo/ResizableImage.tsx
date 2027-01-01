"use client";

import Image from "@tiptap/extension-image";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import { useCallback, useRef } from "react";
import { useI18n } from "@/hooks/useI18n";

/**
 * Resizable image, ported from Indicatorlight's focudo editor: the selected
 * image grows a bottom-right drag handle; the width is stored as a percentage
 * (`<img src="..." width="60%">`), so it scales with the panel.
 */
export const ResizableImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      width: {
        default: null,
        parseHTML: (element) => element.getAttribute("width") ?? null,
        renderHTML: (attributes) => (attributes.width ? { width: attributes.width } : {}),
      },
    };
  },
  addNodeView() {
    return ReactNodeViewRenderer(ImageNodeView);
  },
});

function ImageNodeView(props: NodeViewProps) {
  const { t } = useI18n();
  const { node, updateAttributes, selected } = props;
  const wrapRef = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);

  const onHandleMouseDown = useCallback(
    (event: React.MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      dragging.current = true;
      const wrap = wrapRef.current;
      if (!wrap) return;
      const container = wrap.parentElement;
      const startX = event.clientX;
      const startWidth = wrap.getBoundingClientRect().width;
      const baseWidth = container ? container.getBoundingClientRect().width : startWidth;

      const onMove = (moveEvent: MouseEvent) => {
        if (!dragging.current) return;
        const dx = moveEvent.clientX - startX;
        // A stored pixel width converts to a percentage on the first drag.
        const current = node.attrs.width;
        const currentPct = typeof current === "string" && current.endsWith("%")
          ? parseFloat(current)
          : (startWidth / baseWidth) * 100;
        let pct = currentPct * ((startWidth + dx) / startWidth);
        pct = Math.min(100, Math.max(10, pct));
        updateAttributes({ width: `${Math.round(pct)}%` });
      };
      const onUp = () => {
        dragging.current = false;
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [node.attrs.width, updateAttributes],
  );

  const width = node.attrs.width;
  return (
    <NodeViewWrapper className="todo-resize-img-wrap" data-selected={selected || undefined}>
      <div ref={wrapRef} className="todo-resize-img-box" style={{ width: width ?? "auto", maxWidth: "100%" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={node.attrs.src} alt={node.attrs.alt || ""} draggable={false} />
        <span className="todo-resize-handle" onMouseDown={onHandleMouseDown} title={t("todos.resizeImage")} />
      </div>
    </NodeViewWrapper>
  );
}
