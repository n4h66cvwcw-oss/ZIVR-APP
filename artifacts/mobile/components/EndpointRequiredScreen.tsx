import React from "react";
import { StyleSheet, Text, View } from "react-native";

/** Shown when the build has no https API origin. No host is named here. */
export function EndpointRequiredScreen() {
  return (
    <View style={styles.screen}>
      <Text style={styles.title}>This build cannot reach ZIVR</Text>
      <Text style={styles.body}>
        The API origin is missing or is not https. Install a build configured with a valid https origin.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 28,
    backgroundColor: "#0A0E1A",
  },
  title: {
    color: "#E8E8F0",
    fontSize: 22,
    fontWeight: "700",
    textAlign: "center",
    marginBottom: 12,
  },
  body: {
    color: "#C9C9D8",
    fontSize: 16,
    lineHeight: 22,
    textAlign: "center",
  },
});
