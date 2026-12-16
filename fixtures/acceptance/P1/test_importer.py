import unittest
from importer import parse_customers


class TestImporter(unittest.TestCase):
    def test_ordinary_customer(self) -> None:
        self.assertEqual(parse_customers("Alice Lee,300\n"), [("Alice Lee", 300)])

    def test_comma_in_quoted_customer_name(self) -> None:
        self.assertEqual(parse_customers('"Zhang, San",100\n'), [("Zhang, San", 100)])


if __name__ == "__main__":
    unittest.main()
