import type { ReactNode } from "react";
import { Icon, SettingsSelect, type SettingsSelectProps } from "@getpaseo/plugin/client/ui";
import { Platform, Pressable, Switch, Text, TextInput, View } from "react-native";

import { useWorkflowTheme } from "./theme";

export function Action({ label, accessibilityLabel, onPress, active, primary, disabled, icon, quiet, danger }: {
  label: string; onPress: () => void; active?: boolean; primary?: boolean; disabled?: boolean;
  accessibilityLabel?: string; icon?: string; quiet?: boolean; danger?: boolean;
}) {
  const { colors, focus } = useWorkflowTheme();
  const color = primary ? colors.onPrimary : danger ? colors.danger : active ? colors.accentText : colors.text;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ selected: active, disabled }}
      disabled={disabled} onPress={onPress}
      style={({ pressed }) => [focus, {
        borderRadius: 8, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 7, minHeight: 34,
        backgroundColor: primary ? colors.primary : active || pressed ? colors.accentSoft : quiet ? "transparent" : colors.panel,
        borderColor: active ? colors.accent : primary ? colors.control : quiet ? "transparent" : colors.border,
        opacity: disabled ? 0.45 : 1, flexDirection: "row", gap: 6, alignItems: "center", justifyContent: "center",
      }]}>
      {icon && <Icon name={icon} size={14} color={color} />}
      <Text style={{ color, fontSize: 12, fontWeight: "600", flexShrink: 1 }}>{label}</Text>
    </Pressable>
  );
}

export function Field({ label, value, edit, multiline, numeric, hint, placeholder }: {
  label: string; value: string; edit: (value: string) => void; multiline?: boolean; numeric?: boolean;
  hint?: string; placeholder?: string;
}) {
  const { styles, colors, focus } = useWorkflowTheme();
  return (
    <View style={{ gap: 5 }}>
      <Text style={[styles.body, { fontSize: 12, fontWeight: "600" }]}>{label}</Text>
      {hint && <Text style={styles.muted}>{hint}</Text>}
      <TextInput accessibilityLabel={label} value={value} onChangeText={edit}
        style={[styles.input, focus, multiline && { minHeight: 80, textAlignVertical: "top" }]}
        multiline={multiline} keyboardType={numeric ? "number-pad" : "default"}
        placeholder={placeholder} placeholderTextColor={colors.muted} autoCapitalize="none" autoCorrect={false} />
    </View>
  );
}

export function Choices({ items, selected, change, empty }: {
  items: { id: string; name: string }[];
  selected: readonly string[];
  change: (id: string) => void;
  empty: string;
}) {
  const { styles } = useWorkflowTheme();
  return <View style={styles.row}>{items.length
    ? items.map(item => <Action key={item.id} label={item.name} active={selected.includes(item.id)}
      onPress={() => change(item.id)} />)
    : <Text style={styles.muted}>{empty}</Text>}</View>;
}

type ToggleProps = { label: string; value: boolean; edit: (value: boolean) => void; disabled?: boolean };

export function ToggleControl({ label, value, edit, disabled }: ToggleProps) {
  const { styles, colors, focus } = useWorkflowTheme();
  const thumb = colors.switchThumb;
  const webColors = Platform.select({ web: { activeThumbColor: thumb } });
  return <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
    <Text aria-hidden style={styles.muted}>{value ? "On" : "Off"}</Text>
    <Switch {...webColors} accessibilityLabel={label} value={value} onValueChange={edit} disabled={disabled}
      style={focus} trackColor={{ false: colors.switchOff, true: colors.switchOn }}
      ios_backgroundColor={colors.switchOff} thumbColor={thumb} />
  </View>;
}

export function Toggle(props: ToggleProps) {
  const { styles } = useWorkflowTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <Text style={[styles.body, { flexShrink: 1 }]}>{props.label}</Text>
      <ToggleControl {...props} />
    </View>
  );
}

export function Checklist({ items, selected, change, empty }: {
  items: { id: string; name: string }[];
  selected: readonly string[];
  change: (id: string) => void;
  empty?: string;
}) {
  const { styles, colors, focus } = useWorkflowTheme();
  if (!items.length) return empty ? <Text style={styles.muted}>{empty}</Text> : null;

  return <View style={{ gap: 3 }}>
    {items.map(item => {
      const checked = selected.includes(item.id);
      const keyboard = Platform.select({ web: {
        tabIndex: 0 as const,
        onKeyDown: (event: { key?: string; preventDefault: () => void }) => {
          if (event.key !== " ") return;
          event.preventDefault();
          change(item.id);
        },
      } });
      return <Pressable key={item.id} {...keyboard} accessibilityRole="checkbox" aria-checked={checked}
        onPress={() => change(item.id)} style={({ pressed }) => [focus, {
          flexDirection: "row", alignItems: "center", gap: 9, minHeight: 34, padding: 6,
          borderRadius: 6, backgroundColor: pressed ? colors.accentSoft : "transparent",
        }]}>
        <View style={{ width: 16, height: 16, borderWidth: 1, borderRadius: 4, alignItems: "center", justifyContent: "center",
          borderColor: checked ? colors.accent : colors.control, backgroundColor: checked ? colors.primary : colors.panel }}>
          {checked && <Icon name="Check" size={12} color={colors.onPrimary} />}
        </View>
        <Text style={[styles.body, { flexShrink: 1 }]}>{item.name}</Text>
      </Pressable>;
    })}
  </View>;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  const { styles } = useWorkflowTheme();
  return <View style={styles.section}><Text style={styles.heading}>{title}</Text>{children}</View>;
}


export function CompactSelect<Value extends string>(props: SettingsSelectProps<Value>) {
  return <View style={{ alignSelf: "flex-start", width: 320, maxWidth: "100%" }}>
    <SettingsSelect {...props} />
  </View>;
}
