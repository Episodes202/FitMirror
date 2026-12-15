import unittest
from .metrics import evaluate, match_units, validate_dataset, agreement, paired_changes


class MetricsTests(unittest.TestCase):
    def clip(self):
        return {
            "id": "C1",
            "participant_id": "P01",
            "split": "test",
            "exercise": "squat",
            "view": "side",
            "reps": 1,
            "units": [{"start": 0, "end": 3, "labels": ["squat_depth"]}],
        }

    def test_missing_output_is_failure_not_correct(self):
        result = evaluate([self.clip()], [])
        self.assertEqual(result["count_exact_accuracy"], 0)
        self.assertEqual(result["labels"]["squat_depth"]["fn"], 1)
        self.assertIsNone(result["macro_f1"])
        self.assertIsNone(result["count_mae_scored_clips"])
        self.assertEqual(result["unit_match_rate"], 0)

    def test_unobservable_label_never_becomes_negative(self):
        result = evaluate(
            [self.clip()],
            [{"id": "C1", "reps": 1, "units": [{"start": 0, "end": 3, "labels": ["squat_depth"]}]}],
        )
        self.assertEqual(result["labels"]["squat_depth"]["f1"], 1)
        self.assertNotIn("tn", result["labels"]["squat_knee_valgus"])

    def test_participant_leakage_rejected(self):
        a = self.clip()
        b = {**a, "id": "C2", "split": "development"}
        with self.assertRaises(ValueError):
            validate_dataset([a, b])

    def test_iou_one_to_one(self):
        unit = {"start": 0, "end": 2}
        pairs, missed, extra = match_units([unit, unit], [unit])
        self.assertEqual(len(pairs), 1)
        self.assertEqual(len(missed), 1)

    def test_all_eight_labels_fixed_macro(self):
        from .metrics import LABELS

        clips = []
        preds = []
        for i, (label, (ex, view)) in enumerate(LABELS.items()):
            c = {
                "id": str(i),
                "participant_id": "P01",
                "split": "test",
                "exercise": ex,
                "view": view,
                "duration_seconds": 2,
                "reps": 1,
                "hold_seconds": 2,
                "units": [{"start": 0, "end": 2, "labels": [label]}],
            }
            clips.append(c)
            preds.append({**c, "has_output": True})
        self.assertEqual(evaluate(clips, preds)["macro_f1"], 1)

    def test_mixed_split_cannot_inflate_test_score(self):
        a = self.clip()
        b = {**a, "id": "C2", "participant_id": "P02", "split": "development"}
        with self.assertRaises(ValueError):
            evaluate([a, b], [])

    def test_synthetic_and_real_not_pooled(self):
        a = self.clip()
        b = {**a, "id": "C2", "synthetic": True}
        with self.assertRaises(ValueError):
            evaluate([a, b], [])

    def test_prediction_cannot_relabel_synthetic_as_real(self):
        with self.assertRaises(ValueError):
            evaluate([self.clip()], [{"id": "C1", "synthetic": True, "reps": 1}])

    def test_prediction_cycles_already_use_relative_seconds(self):
        from types import SimpleNamespace
        from .predict import prediction_units

        report = {
            "cycles": [{"start_time": 1, "end_time": 4, "labels": [], "complete": True}],
            "state_log": [{"time": 2, "to": "bottom"}],
        }
        units = prediction_units(SimpleNamespace(exercise="squat"), report, [], 1720000000)
        self.assertEqual(units[0]["start"], 1)
        self.assertEqual(units[0]["phase_boundaries"], {"bottom": 2})

    def test_duplicate_detection_not_false_positive_rate_denominator(self):
        c = self.clip()
        u = {"start": 0, "end": 3, "labels": ["squat_depth"]}
        r = evaluate([c], [{"id": "C1", "reps": 3, "units": [u, u, u]}])
        self.assertEqual(r["labels"]["squat_depth"]["fp"], 2)
        self.assertIsNone(r["labels"]["squat_depth"]["false_positive_rate"])

    def test_quality_coverage_distinct_from_iou_match(self):
        c = {**self.clip(), "frame_count": 100}
        u = {"start": 0, "end": 3, "labels": ["squat_depth"]}
        r = evaluate(
            [c],
            [{"id": "C1", "reps": 1, "units": [u], "quality": {"frames": 100, "valid_frames": 1}}],
        )
        self.assertEqual(r["unit_match_rate"], 1)
        self.assertEqual(r["scorable_frame_coverage"], 0.01)

    def test_kappa_degenerate_explicit(self):
        self.assertIsNone(agreement([1, 1], [1, 1])["cohen_kappa"])
        self.assertEqual(agreement([0, 1], [0, 1])["cohen_kappa"], 1)

    def test_pair_rejects_pseudoreplication(self):
        with self.assertRaises(ValueError):
            paired_changes([{"participant_id": "P1", "before": 3, "after": 2}] * 2)

    def test_zero_change_preserved(self):
        result = paired_changes([{"participant_id": "P1", "before": 3, "after": 3}])
        self.assertEqual(result["zero_differences"], 1)
        self.assertIsNone(result["wilcoxon_p"])


if __name__ == "__main__":
    unittest.main()
