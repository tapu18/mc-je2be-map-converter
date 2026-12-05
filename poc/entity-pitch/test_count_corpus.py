"""Synthetic inputs only; no distribution-map command text."""
import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from count_corpus import classify


class PitchCounts(unittest.TestCase):
    def test_executor_type_and_context_are_distinct(self):
        self.assertEqual(classify('execute as @e[type=armor_stand] at @e[type=pig] run tp @s ^ ^ ^1 ~ ~5'),
                         {('local', 'pig'), ('tp_relative_pitch', 'armor_stand')})

    def test_rotated_as_and_literal_override(self):
        self.assertEqual(classify('execute as @e[type=marker] rotated as @s run tp @s ^ ^ ^1'),
                         {('rotated_as', 'marker'), ('local', 'marker')})
        self.assertEqual(classify('execute as @e[type=armor_stand] at @s rotated 0 -45 run tp @s ^ ^ ^1'),
                         {('local', 'explicit_rotation')})

    def test_relative_rotation_and_self_filters_keep_inherited_pitch(self):
        self.assertEqual(classify('execute as @e[type=armor_stand] at @s[tag=probe] rotated ~ ~5 run tp @s ^ ^ ^1'),
                         {('local', 'armor_stand')})
        self.assertEqual(classify('execute as @e[type=armor_stand] at @s facing 0 100 0 run tp @s ^ ^ ^1'),
                         {('local', 'explicit_rotation')})

    def test_payloads_and_negated_types_are_not_evidence(self):
        self.assertEqual(classify('data merge entity @e[limit=1] {Command:"tp @e[type=armor_stand] ^ ^ ^1 0 30"}'), set())
        self.assertEqual(classify('say execute rotated as @e[type=pig] run tp @s ^ ^ ^1'), set())
        self.assertEqual(classify('tp @e[type=!armor_stand] ~ ~ ~ 0 -30'), {('tp_nonzero_pitch', 'unresolved')})

    def test_legacy_detect_and_namespaced_tp(self):
        self.assertEqual(classify('execute @e[type=armor_stand] ~ ~ ~ detect ~ ~-1 ~ stone 0 tp @s ^ ^ ^1'), {('local', 'armor_stand')})
        self.assertEqual(classify('minecraft:tp @e[type=minecraft:marker] ~ ~ ~ 0 0'), {('tp_zero_pitch', 'marker')})


if __name__ == '__main__':
    unittest.main()
