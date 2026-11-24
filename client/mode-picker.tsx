import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { ENSEMBLE_MODES, type EnsembleModeId } from "../shared/rpc";

type T = (key: string, options?: Record<string, unknown>) => string;

export interface ModePickerProps {
  value: EnsembleModeId;
  onChange(mode: EnsembleModeId): void;
  theme: PluginTheme;
  t: T;
}

/**
 * The ensemble's mode, as a dropdown that explains each mode in a tooltip box
 * beside the list while the pointer is on it (or keyboard focus, or a long press
 * on touch screens). The app's SettingsSelect cannot describe its options, hence
 * this control. The chosen mode's summary stays under the label.
 */
export function ModePicker({ value, onChange, theme, t }: ModePickerProps) {
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState<EnsembleModeId | null>(null);

  const styles = useMemo(
    () => ({
      wrap: {},
      row: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      text: { flex: 1, gap: 2 },
      label: { color: theme.colors.foreground, fontSize: 14 },
      hint: { color: theme.colors.foregroundMuted, fontSize: 12 },
      trigger: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
      },
      triggerText: { color: theme.colors.foreground, fontSize: 14 },
      // In the layout, not floating: the dialog scrolls and would clip a floating menu.
      menu: {
        flexDirection: "row" as const,
        alignItems: "flex-start" as const,
        gap: 12,
        marginTop: 6,
        padding: 6,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface0,
      },
      list: { width: 150 },
      item: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        justifyContent: "space-between" as const,
        gap: 12,
        paddingHorizontal: 12,
        paddingVertical: 8,
      },
      itemHover: { backgroundColor: theme.colors.surface2, borderRadius: 6 },
      itemText: { color: theme.colors.foreground, fontSize: 14 },
      // Beside the list. Its height follows the text, but the list does not move under the pointer.
      tooltip: {
        flex: 1,
        padding: 12,
        gap: 6,
        borderRadius: 8,
        backgroundColor: theme.colors.foreground,
      },
      tooltipTitle: { color: theme.colors.surface0, fontSize: 13, fontWeight: "600" as const },
      tooltipText: { color: theme.colors.surface0, fontSize: 12, lineHeight: 18 },
      idle: { flex: 1, padding: 12, color: theme.colors.foregroundMuted, fontSize: 12 },
    }),
    [theme],
  );

  function choose(mode: EnsembleModeId) {
    onChange(mode);
    setOpen(false);
    setHovered(null);
  }

  return (
    <View style={styles.wrap}>
      <View style={styles.row}>
        <View style={styles.text}>
          <Text style={styles.label}>{t("ensembleEditor.mode")}</Text>
          <Text style={styles.hint}>{t(`modeHint.${value}`)}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${t("ensembleEditor.mode")}: ${t(`mode.${value}`)}`}
          accessibilityState={{ expanded: open }}
          onPress={() => {
            setOpen((prev) => !prev);
            setHovered(null);
          }}
          style={styles.trigger}
        >
          <Text style={styles.triggerText}>{t(`mode.${value}`)}</Text>
          <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>
      {open ? (
        <View style={styles.menu}>
          <View style={styles.list} accessibilityRole="menu">
            {ENSEMBLE_MODES.map((mode) => (
              <Pressable
                key={mode}
                accessibilityRole="menuitem"
                accessibilityLabel={t(`mode.${mode}`)}
                accessibilityHint={t(`modeDetail.${mode}`)}
                accessibilityState={{ selected: mode === value }}
                onHoverIn={() => setHovered(mode)}
                onHoverOut={() => setHovered((prev) => (prev === mode ? null : prev))}
                onFocus={() => setHovered(mode)}
                onLongPress={() => setHovered(mode)}
                onPress={() => choose(mode)}
                style={[styles.item, hovered === mode ? styles.itemHover : null]}
              >
                <Text style={styles.itemText}>{t(`mode.${mode}`)}</Text>
                {mode === value ? <Icon name="Check" size={14} color={theme.colors.foregroundMuted} /> : null}
              </Pressable>
            ))}
          </View>
          {hovered ? (
            <View style={styles.tooltip} pointerEvents="none">
              <Text style={styles.tooltipTitle}>{t(`mode.${hovered}`)}</Text>
              <Text style={styles.tooltipText}>{t(`modeDetail.${hovered}`)}</Text>
            </View>
          ) : (
            <Text style={styles.idle}>{t("ensembleEditor.modeTooltipIdle")}</Text>
          )}
        </View>
      ) : null}
    </View>
  );
}
