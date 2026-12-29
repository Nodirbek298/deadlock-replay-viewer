import notes from './itemNotes.json' with { type: 'json' };

const extra = {
  healththreshold: ['Health Threshold', '%'],
  respawndelay: ['Respawn Delay', 's'],
  damagethresholdduration: ['Damage Window', 's'],
  knockupduration: ['Knockup Duration', 's'],
  triggerradius: ['Trigger Radius', 'm'],
  bonusgoldperminute: ['Souls per Minute', ''],
};

function stat(name, property, strings) {
  const raw = String(property?.m_strValue);
  const value = Number(raw.replace(/m$/, ''));
  if (!value || !Number.isFinite(value)) return;
  const key = (property.m_strLocTokenOverride || name).replace(/^#/, '').toLowerCase();
  let label = strings.get(key + '_label') || extra[key]?.[0];
  if (!label) return;
  if (name === 'DeathImmunityDamageReduction') label = 'Outgoing Damage';
  if (property.m_eApplyFilter === 'EApplyFilter_OnlyIfImbued' && !/imbued/i.test(label)) label = 'Imbued ' + label;
  const prefix = strings.get(key + '_prefix');
  const sign = value < 0 || prefix === '-' ? '-' : prefix === '+' || prefix === '{s:sign}' ? '+' : '';
  let unit = strings.get(key + '_postfix') ?? extra[key]?.[1] ?? '';
  if (unit.trim() === 'm' && /speed/i.test(label)) unit = 'm/s';
  return [sign + Math.abs(value) + unit, label];
}

export function itemEffects(ability, strings) {
  const props = ability.m_mapAbilityProperties ?? {};
  const seconds = Number(props.AbilityCooldown?.m_strValue);
  const effects = [];
  for (const section of ability.m_vecTooltipSectionInfo ?? []) {
    for (const row of section.m_vecSectionAttributes ?? []) {
      const kind = (row.m_eAbilitySectionType ?? section.m_eAbilitySectionType ?? 'EArea_Passive').replace(/^EArea_/, '');
      const names = [
        ...row.m_vecElevatedAbilityProperties ?? [],
        ...(row.m_vecImportantAbilityProperties ?? []).map(p => p.m_strStatusEffectValue || p.m_strImportantProperty),
        ...row.m_vecAbilityProperties ?? [],
      ];
      const stats = [...new Set(names)].filter(n => n && n !== 'AbilityCooldown')
        .map(n => stat(n, props[n], strings)).filter(Boolean);
      const key = row.m_strLocString?.replace(/^#/, '').toLowerCase();
      const text = notes[key]?.replace(/\{(\w+)\}/g, (_, name) => {
        const value = props[name]?.m_strValue;
        if (value == null) throw new Error('Missing ' + name + ' for ' + key);
        return value;
      });
      const timed = names.includes('AbilityCooldown') || kind === 'Active';
      const cooldown = timed && seconds > 0 && !effects.some(e => e.cooldown) ? seconds : undefined;
      if (stats.length || text || cooldown) effects.push({ kind, text, stats, cooldown });
    }
  }
  return effects;
}
