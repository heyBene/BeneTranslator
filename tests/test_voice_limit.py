"""Run in the speech container. No model files required."""
import unittest

import numpy as np

from speakers import Voices


class LimitTests(unittest.TestCase):
    def setUp(self):
        self.a, self.b, self.c = np.eye(3)

    def test_single_outlier_does_not_enroll(self):
        voices = Voices((None,None), None)
        self.assertEqual(voices.enroll(self.a), 0)
        self.assertIsNone(voices.identify(self.c, 1.0))
        self.assertEqual(voices.identify(self.a, 1.48), 0)
        self.assertEqual(len(voices.profiles), 1)

    def test_consistent_third_voice_requires_room(self):
        for limit in (2,3,8):
            voices = Voices((None,None),None,limit)
            voices.enroll(self.a)
            voices.enroll(self.b)
            self.assertIsNone(voices.identify(self.c, 1))
            self.assertIsNone(voices.identify(self.c, 1.48))
            self.assertEqual(voices.identify(self.c,1.96),None if limit==2 else 2)
            self.assertEqual(len(voices.profiles),min(3,limit))
            self.assertEqual(voices.match(self.b)[0],1)
            self.assertIsNone(voices.match((self.b+self.a)/2**.5)[0])


if __name__ == '__main__':
    unittest.main()
