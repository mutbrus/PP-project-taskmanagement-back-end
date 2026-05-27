exports.error = (msg) => {
    console.error(msg);
    return { status: "error", statusCode: 500, messageCode: 500, message: "Internal Server Error" };
}

exports.fail = (code = 400, message) => {
    if (typeof code === "string" && message === undefined) {
        message = code;
        code = 400;
    }

    const statusCode = Number(code) || 400;
    return {
        status: "fail",
        statusCode,
        messageCode: statusCode,
        message: message || "Request failed",
        error: "",
    };
}

exports.success = (data) => {
    return { status: "success", statusCode: 200, message: "OK", messageCode: 200, data };
}

exports.expired = () => {
    return { status: "expired", statusCode: 401, messageCode: 401, message: "Your access is expired." };
}
